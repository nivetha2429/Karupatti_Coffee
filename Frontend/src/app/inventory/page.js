"use client";

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  HiChevronLeft, HiPlus, HiChevronDown, HiX, HiSearch, HiPencil, HiTrash,
  HiArrowUp, HiArrowDown, HiExclamationCircle, HiCheckCircle, HiDownload,
  HiUpload, HiTag, HiCube, HiRefresh, HiPhotograph,
} from "react-icons/hi";
import { stockAPI, purchasesAPI, productsAPI, settingsAPI, imagesAPI } from "@/app/lib/api";
import ImageUpload from "@/app/components/ImageUpload";
import { getISTToday } from "@/app/lib/dateUtils";

const UNITS = ["pcs", "cup", "plate", "packet", "bottle", "kg", "g", "ltr", "ml"];

const TABS = [
  { id: "products",   label: "Products",   icon: HiCube },
  { id: "categories", label: "Categories", icon: HiTag },
  { id: "brands",     label: "Brands",     icon: HiTag },
  { id: "stock",      label: "Stock",      icon: HiRefresh },
  { id: "purchase",   label: "New Purchase" },
  { id: "history",    label: "Purchases" },
  { id: "log",        label: "Stock Log" },
];

const EMPTY_PRODUCT = {
  name: "", price: "", mrp: "", purchaseRate: "", type: "", brand: "",
  sku: "", barcode: "", hsn: "", unit: "pcs", description: "", imageUrl: "", imageQuery: "",
  isAvailable: true, favorite: false, trackStock: false, stock: "", lowStockAlert: "", taxRate: "",
  variants: [],
};

/** Reorder point actually in force for a product. */
const alertLevel = (p, shopLimit) => (Number(p.lowStockAlert) > 0 ? Number(p.lowStockAlert) : shopLimit);

function stockState(p, shopLimit) {
  if (!p.trackStock) return { label: "Not tracked", tone: "bg-gray-100 text-gray-500" };
  const s = Number(p.stock) || 0;
  if (s <= 0) return { label: "Out of stock", tone: "bg-red-100 text-red-700" };
  if (s <= alertLevel(p, shopLimit)) return { label: "Low", tone: "bg-orange-100 text-orange-700" };
  return { label: "In stock", tone: "bg-green-100 text-green-700" };
}

/** Margin on the selling price, or null when there's no cost to compare against. */
function margin(price, cost) {
  const p = Number(price) || 0, c = Number(cost) || 0;
  if (!c || !p) return null;
  return Math.round(((p - c) / p) * 100);
}

export default function InventoryPage() {
  const router = useRouter();
  const [isVerified, setIsVerified] = useState(false);
  const [role, setRole] = useState("cashier");
  const [activeTab, setActiveTab] = useState("products");
  // Open a tab straight from a link, e.g. /inventory?tab=categories (POS "Manage categories")
  useEffect(() => {
    try {
      const t = new URLSearchParams(window.location.search).get("tab");
      if (t && TABS.some((x) => x.id === t)) setActiveTab(t);
    } catch {}
  }, []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState(null);   // { text, tone }

  // Catalog
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [brands, setBrands] = useState([]);
  const [shopLimit, setShopLimit] = useState(10);
  const [stats, setStats] = useState(null);

  // New Purchase (unchanged behaviour)
  const [purchaseForm, setPurchaseForm] = useState({
    supplier: "", phone: "", invoiceNumber: "", date: getISTToday(), items: [],
  });
  const [searchProduct, setSearchProduct] = useState("");
  const [suggestions, setSuggestions] = useState([]);

  const [purchases, setPurchases] = useState([]);
  const [expandedPurchase, setExpandedPurchase] = useState(null);

  const [stockLog, setStockLog] = useState([]);
  const [logTypeFilter, setLogTypeFilter] = useState("all");

  const canManage = role === "admin" || role === "manager";

  const flash = useCallback((text, tone = "ok") => {
    setToast({ text, tone });
    setTimeout(() => setToast(null), 3200);
  }, []);

  // Auth check
  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) { router.replace("/"); return; }
    setRole(localStorage.getItem("userRole") || "cashier");
    setIsVerified(true);
  }, [router]);

  // ---- loaders -------------------------------------------------------------
  const loadCatalog = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [prods, settings] = await Promise.all([
        productsAPI.getAll(),
        settingsAPI.get().catch(() => null),
      ]);
      setProducts(Array.isArray(prods) ? prods.map((p) => ({ ...p, id: p._id || p.id })) : []);
      if (settings) {
        setCategories(settings.productCategories || []);
        setBrands(settings.productBrands || []);
        setShopLimit(settings.lowStockThreshold ?? 10);
      }
      productsAPI.getStats().then(setStats).catch(() => {});
    } catch (err) {
      setError(err.message || "Failed to load products");
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchPurchaseHistory = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const hist = await purchasesAPI.getAll({ limit: 100 });
      setPurchases(Array.isArray(hist) ? hist : []);
    } catch (err) { setError(err.message || "Failed to load purchases"); }
    finally { setLoading(false); }
  }, []);

  const fetchStockLog = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const log = await stockAPI.getLog({ limit: 200 });
      setStockLog(Array.isArray(log) ? log : []);
    } catch (err) { setError(err.message || "Failed to load stock log"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (!isVerified) return;
    if (["products", "categories", "brands", "stock", "purchase"].includes(activeTab)) {
      if (products.length === 0) loadCatalog();
    }
    if (activeTab === "history") fetchPurchaseHistory();
    if (activeTab === "log") fetchStockLog();
  }, [isVerified, activeTab]); // eslint-disable-line react-hooks/exhaustive-deps

  // Purchase-tab product suggestions
  useEffect(() => {
    if (searchProduct.trim() && products.length > 0) {
      const q = searchProduct.toLowerCase();
      setSuggestions(
        products
          .filter((p) => (p.name || "").toLowerCase().includes(q) || (p.sku || "").toLowerCase().includes(q))
          .slice(0, 6)
          .map((p) => ({ ...p, id: p.id, purchaseRate: p.purchaseRate || 0 }))
      );
    } else {
      setSuggestions([]);
    }
  }, [searchProduct, products]);

  // ---- purchase handlers (unchanged contract) ------------------------------
  const handleAddPurchaseItem = (product) => {
    const existing = purchaseForm.items.find((i) => i.productId === product.id);
    if (existing) {
      setPurchaseForm({
        ...purchaseForm,
        items: purchaseForm.items.map((i) => (i.productId === product.id ? { ...i, qty: i.qty + 1 } : i)),
      });
    } else {
      setPurchaseForm({
        ...purchaseForm,
        items: [...purchaseForm.items, {
          productId: product.id, product: product.name, qty: 1, costPrice: product.purchaseRate || 0,
        }],
      });
    }
    setSearchProduct(""); setSuggestions([]);
  };

  const handleRemovePurchaseItem = (productId) => {
    setPurchaseForm({ ...purchaseForm, items: purchaseForm.items.filter((i) => i.productId !== productId) });
  };

  const handleSavePurchase = async () => {
    if (!purchaseForm.supplier.trim()) { flash("Enter a supplier name", "err"); return; }
    if (purchaseForm.items.length === 0) { flash("Add at least one item", "err"); return; }

    setLoading(true); setError("");
    try {
      await purchasesAPI.create({
        supplier: purchaseForm.supplier,
        phone: purchaseForm.phone,
        invoiceNumber: purchaseForm.invoiceNumber,
        date: purchaseForm.date,
        items: purchaseForm.items.map((i) => ({ productId: i.productId, quantity: i.qty, costPrice: i.costPrice })),
      });
      setPurchaseForm({ supplier: "", phone: "", invoiceNumber: "", date: getISTToday(), items: [] });
      flash("Purchase saved");
      setActiveTab("history");
      await fetchPurchaseHistory();
      loadCatalog();
    } catch (err) {
      setError(err.message || "Failed to save purchase");
    } finally { setLoading(false); }
  };

  const getStockStatus = (stock, minStock) => {
    if (stock === 0) return { label: "Out", color: "bg-red-100 text-red-700" };
    if (stock <= minStock) return { label: "Low", color: "bg-orange-100 text-orange-700" };
    return { label: "In Stock", color: "bg-green-100 text-green-700" };
  };

  if (!isVerified) {
    return (
      <div className="flex items-center justify-center min-h-[100dvh] bg-white">
        <div className="text-center">
          <div className="w-10 h-10 border-4 border-coffee border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-coffee-light font-body">Verifying access...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-gray-50">
      <style dangerouslySetInnerHTML={{ __html: `
        .tnum { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }
        .no-scrollbar::-webkit-scrollbar { display: none; }
        .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
      ` }} />

      {/* Header */}
      <header className="sticky top-0 z-30 bg-coffee-dark text-cream shadow-md">
        <div className="flex items-center justify-between px-3 sm:px-5 py-3 min-h-[56px] gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => router.back()}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition"
              aria-label="Back"
            >
              <HiChevronLeft className="w-6 h-6" />
            </button>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold text-cream font-display leading-tight">Products &amp; Stock</h1>
              {stats && (
                <p className="text-[12px] text-cream/60 leading-tight tnum">
                  {stats.totalProducts} products · {categories.length} categories · {stats.lowStock} low · {stats.outOfStock} out
                </p>
              )}
            </div>
          </div>
          <button
            onClick={loadCatalog}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition"
            title="Reload"
          >
            <HiRefresh className={`w-5 h-5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 px-2 sm:px-4 pb-2 overflow-x-auto no-scrollbar">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex-shrink-0 h-10 px-3.5 rounded-lg text-[13px] font-bold whitespace-nowrap transition ${
                activeTab === tab.id ? "bg-cream text-coffee-dark" : "text-cream/70 hover:bg-white/10"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </header>

      {/* Toast */}
      {toast && (
        <div className={`fixed top-24 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 h-12 rounded-xl shadow-lg text-sm font-bold ${
          toast.tone === "err" ? "bg-red-600 text-white" : "bg-green-600 text-white"
        }`}>
          {toast.tone === "err" ? <HiExclamationCircle className="w-5 h-5" /> : <HiCheckCircle className="w-5 h-5" />}
          {toast.text}
        </div>
      )}

      <main className="p-3 sm:p-5 max-w-[1500px] mx-auto">
        {error && (
          <div className="mb-3 flex items-start gap-2 bg-red-50 border-2 border-red-200 rounded-xl p-3">
            <HiExclamationCircle className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-red-700 font-semibold flex-1">{error}</p>
            <button onClick={() => setError("")} className="text-red-400 hover:text-red-600"><HiX className="w-5 h-5" /></button>
          </div>
        )}

        {activeTab === "products" && (
          <ProductsTab
            products={products} categories={categories} brands={brands}
            shopLimit={shopLimit} canManage={canManage} loading={loading}
            onChanged={loadCatalog} flash={flash} setError={setError}
          />
        )}

        {activeTab === "categories" && (
          <CategoriesTab
            categories={categories} products={products} canManage={canManage}
            onChanged={loadCatalog} flash={flash} setError={setError}
          />
        )}

        {activeTab === "brands" && (
          <BrandsTab
            brands={brands} products={products} canManage={canManage}
            onChanged={loadCatalog} flash={flash} setError={setError}
          />
        )}

        {activeTab === "stock" && (
          <StockTab
            products={products} categories={categories} shopLimit={shopLimit}
            canManage={canManage} onChanged={loadCatalog} flash={flash} setError={setError}
          />
        )}

        {activeTab === "purchase" && (
          <NewPurchase
            form={purchaseForm}
            setForm={setPurchaseForm}
            searchProduct={searchProduct}
            setSearchProduct={setSearchProduct}
            suggestions={suggestions}
            onAddItem={handleAddPurchaseItem}
            onRemoveItem={handleRemovePurchaseItem}
            onSave={handleSavePurchase}
            loading={loading}
          />
        )}

        {activeTab === "history" && (
          <PurchaseHistory
            purchases={purchases}
            loading={loading}
            expandedPurchase={expandedPurchase}
            setExpandedPurchase={setExpandedPurchase}
          />
        )}

        {activeTab === "log" && (
          <StockLog
            log={stockLog}
            loading={loading}
            logTypeFilter={logTypeFilter}
            setLogTypeFilter={setLogTypeFilter}
          />
        )}
      </main>
    </div>
  );
}

// ===========================================================================
// PRODUCTS TAB — search, filter, bulk edit, CSV in/out
// ===========================================================================
const BULK_ACTIONS = [
  { id: "available",    label: "Mark available" },
  { id: "unavailable",  label: "Mark unavailable" },
  { id: "trackStock",   label: "Track stock" },
  { id: "untrackStock", label: "Stop tracking stock" },
  { id: "category",     label: "Move to category…", needs: "category" },
  { id: "brand",        label: "Set brand…",        needs: "brand" },
  { id: "priceAdjust",  label: "Change price by %…", needs: "percent" },
  { id: "lowStockAlert",label: "Set low-stock alert…", needs: "number" },
  { id: "delete",       label: "Delete",            danger: true },
];

const CSV_COLUMNS = [
  "name", "price", "mrp", "purchaseRate", "category", "brand", "sku", "barcode",
  "hsn", "unit", "stock", "trackStock", "lowStockAlert", "taxRate", "isAvailable", "description",
];

function toCsv(rows) {
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [CSV_COLUMNS.join(","), ...rows.map((r) => CSV_COLUMNS.map((c) => esc(r[c])).join(","))].join("\n");
}

/** Minimal RFC-4180 parser — handles quoted fields, embedded commas and newlines. */
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (c !== "\r") field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

function ProductsTab({ products, categories, brands, shopLimit, canManage, loading, onChanged, flash, setError }) {
  const [search, setSearch] = useState("");
  const [fCat, setFCat] = useState("");
  const [fBrand, setFBrand] = useState("");
  // Brand filter: with a category picked, its own brands come first, then a line, then the rest
  const brandOptions = useMemo(() => {
    const all = [];
    const add = (list, b) => { const t = String(b || "").trim(); if (t && !list.some((x) => x.toLowerCase() === t.toLowerCase())) list.push(t); };
    brands.forEach((b) => add(all, b));
    products.forEach((p) => add(all, p.brand));
    const sort = (a) => a.sort((x, y) => x.localeCompare(y));
    if (!fCat) return sort(all).map((b) => ({ value: b, label: b }));
    const counts = {};
    products.filter((p) => String(p.type) === String(fCat)).forEach((p) => {
      const k = String(p.brand || "").trim().toLowerCase(); if (k) counts[k] = (counts[k] || 0) + 1;
    });
    const mine = sort(all.filter((b) => counts[b.toLowerCase()]));
    const rest = sort(all.filter((b) => !counts[b.toLowerCase()]));
    return [
      ...mine.map((b) => ({ value: b, label: `${b} (${counts[b.toLowerCase()]})` })),
      ...(mine.length && rest.length ? [{ value: "__sep", label: "──────── other brands ────────", disabled: true }] : []),
      ...rest.map((b) => ({ value: b, label: b })),
    ];
  }, [brands, products, fCat]);
  const [fStock, setFStock] = useState("");
  const [fAvail, setFAvail] = useState("");
  const [fPhoto, setFPhoto] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [editing, setEditing] = useState(null);     // product object or EMPTY_PRODUCT
  const [bulk, setBulk] = useState({ action: "", value: "" });
  const [busy, setBusy] = useState(false);
  const [importReport, setImportReport] = useState(null);
  const fileRef = useRef(null);
  const excelRef = useRef(null);
  const [imgJob, setImgJob] = useState(null); // auto-image progress from the server

  // Poll the background photo finder while it runs, then refresh the list
  useEffect(() => {
    if (!imgJob?.running) return;
    const t = setInterval(async () => {
      try {
        const st = await imagesAPI.autoFillStatus();
        setImgJob(st);
        if (!st.running) {
          clearInterval(t);
          flash(`Photos added for ${st.found} product${st.found === 1 ? "" : "s"}${st.notFound?.length ? ` — ${st.notFound.length} not found, add those by hand` : ""}`);
          await onChanged();
        }
      } catch { clearInterval(t); }
    }, 3000);
    return () => clearInterval(t);
  }, [imgJob?.running]); // eslint-disable-line react-hooks/exhaustive-deps

  const downloadExcel = async () => {
    setBusy(true);
    try { await productsAPI.downloadExcel(); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  const syncExcel = async (file) => {
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name)) { setError("Pick the .xlsx file (Excel)"); return; }
    setBusy(true); setImportReport(null);
    try {
      const res = await productsAPI.syncExcel(file);
      // Photo-link problems don't stop a row from saving — show them with the skipped rows
      setImportReport({ ...res, errors: [...(res.errors || []), ...(res.warnings || [])] });
      const extra = [
        res.newCategories?.length ? `new categories: ${res.newCategories.join(", ")}` : "",
        res.codesAdded ? `${res.codesAdded} product codes added` : "",
        res.imagesSaved ? `${res.imagesSaved} photos saved` : "",
        res.imagesQueued ? `finding photos for ${res.imagesQueued}` : "",
      ].filter(Boolean).join(" · ");
      flash(`Excel synced — ${res.created} added, ${res.updated} updated, ${res.unchanged} same${res.failed ? `, ${res.failed} skipped` : ""}${extra ? ` (${extra})` : ""}`,
            res.failed ? "err" : "ok");
      await onChanged();
      if (res.imagesQueued) setImgJob({ running: true, total: res.imagesQueued, done: 0, found: 0 });
    } catch (err) { setError(err.message); }
    finally { setBusy(false); if (excelRef.current) excelRef.current.value = ""; }
  };

  const autoImages = async () => {
    const missing = products.filter((p) => !p.imageUrl).length;
    if (!missing) { flash("Every product already has a photo"); return; }
    if (!confirm(`Find photos online for ${missing} product${missing === 1 ? "" : "s"} without one? They are saved in your database.`)) return;
    try {
      const st = await imagesAPI.autoFill();
      setImgJob({ ...st, running: true });
    } catch (err) { setError(err.message); }
  };

  const catName = (t) => categories[Number(t) - 1] || `Category ${t}`;

  // Same name (spaces / case ignored) in the same category = duplicate copies
  const dupKey = (p) => `${Number(p.type)}|${String(p.name || "").toLowerCase().replace(/\s+/g, " ").trim()}`;
  const dupGroups = useMemo(() => {
    const g = new Map();
    products.forEach((p) => { const k = dupKey(p); g.set(k, [...(g.get(k) || []), p]); });
    return g;
  }, [products]);
  const dupCount = (p) => dupGroups.get(dupKey(p))?.length || 1;
  const dupTotal = useMemo(() => [...dupGroups.values()].filter((l) => l.length > 1).reduce((n, l) => n + l.length - 1, 0), [dupGroups]);
  // Tick every copy except the best one per name (has code → photo → price → oldest)
  const selectExtraCopies = () => {
    const score = (p) => ((p.sku || "").trim() ? 4 : 0) + (p.imageUrl ? 2 : 0) + (Number(p.price) > 0 ? 1 : 0);
    const extra = [];
    for (const list of dupGroups.values()) {
      if (list.length < 2) continue;
      const keep = [...list].sort((a, b) => score(b) - score(a) || String(a.createdAt || a.id).localeCompare(String(b.createdAt || b.id)))[0];
      list.forEach((p) => { if (p !== keep) extra.push(p.id); });
    }
    setSelected(new Set(extra));
    setBulk({ action: "delete", value: "" });
    flash(`${extra.length} extra cop${extra.length === 1 ? "y" : "ies"} ticked — the one with code / photo is kept. Press Apply to delete.`);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = products.filter((p) => {
      if (fPhoto === "dup" && dupCount(p) < 2) return false;
      if (fCat && String(p.type) !== String(fCat)) return false;
      if (fBrand && (p.brand || "").trim().toLowerCase() !== fBrand.trim().toLowerCase()) return false;
      if (fAvail === "yes" && p.isAvailable === false) return false;
      if (fAvail === "no" && p.isAvailable !== false) return false;
      if (fPhoto === "yes" && !p.imageUrl) return false;
      if (fPhoto === "no" && p.imageUrl) return false;
      if (fPhoto === "nocode" && (p.sku || "").trim()) return false;
      if (fStock === "tracked" && !p.trackStock) return false;
      if (fStock === "untracked" && p.trackStock) return false;
      if (fStock === "low" && !(p.trackStock && (p.stock || 0) > 0 && (p.stock || 0) <= alertLevel(p, shopLimit))) return false;
      if (fStock === "out" && !(p.trackStock && (p.stock || 0) <= 0)) return false;
      if (q) {
        const hay = `${p.name} ${p.sku || ""} ${p.barcode || ""} ${p.brand || ""} ${catName(p.type)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return fPhoto === "dup" ? [...list].sort((a, b) => a.name.localeCompare(b.name)) : list;
  }, [products, search, fCat, fBrand, fStock, fAvail, fPhoto, categories, shopLimit, dupGroups]); // eslint-disable-line react-hooks/exhaustive-deps

  const allShownSelected = filtered.length > 0 && filtered.every((p) => selected.has(p.id));
  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allShownSelected) filtered.forEach((p) => next.delete(p.id));
      else filtered.forEach((p) => next.add(p.id));
      return next;
    });
  };
  const toggleOne = (id) => setSelected((prev) => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  const runBulk = async () => {
    const def = BULK_ACTIONS.find((a) => a.id === bulk.action);
    if (!def) return;
    const ids = [...selected];
    if (ids.length === 0) return;
    if (def.needs && bulk.value === "") { flash("Choose a value first", "err"); return; }
    if (def.danger && !confirm(`Delete ${ids.length} product${ids.length === 1 ? "" : "s"}? This cannot be undone.`)) return;

    setBusy(true);
    try {
      const res = await productsAPI.bulkAction({ ids, action: bulk.action, value: bulk.value });
      flash(`${def.label.replace("…", "")} — ${res.modified} product${res.modified === 1 ? "" : "s"} updated`);
      setSelected(new Set());
      setBulk({ action: "", value: "" });
      await onChanged();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  const remove = async (p) => {
    if (!confirm(`Delete "${p.name}"? This cannot be undone.`)) return;
    try { await productsAPI.delete(p.id); flash(`${p.name} deleted`); await onChanged(); }
    catch (err) { setError(err.message); }
  };

  const toggleAvailable = async (p) => {
    try { await productsAPI.toggle(p.id); await onChanged(); }
    catch (err) { setError(err.message); }
  };

  const exportCsv = () => {
    const rows = filtered.map((p) => ({
      name: p.name, price: p.price, mrp: p.mrp || 0, purchaseRate: p.purchaseRate || 0,
      category: catName(p.type), brand: p.brand || "", sku: p.sku || "", barcode: p.barcode || "",
      hsn: p.hsn || "", unit: p.unit || "pcs", stock: p.stock || 0,
      trackStock: p.trackStock ? "yes" : "no", lowStockAlert: p.lowStockAlert || 0,
      taxRate: p.taxRate || 0, isAvailable: p.isAvailable === false ? "no" : "yes",
      description: p.description || "",
    }));
    const blob = new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `products-${getISTToday()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importCsv = async (file) => {
    if (!file) return;
    setBusy(true); setImportReport(null);
    try {
      const text = await file.text();
      const rows = parseCsv(text);
      if (rows.length < 2) throw new Error("That file has no data rows");
      const header = rows[0].map((h) => h.trim().toLowerCase());
      const idx = (name) => header.indexOf(name.toLowerCase());
      const catIdx = idx("category");
      const payload = rows.slice(1).map((r) => {
        const get = (n) => { const i = idx(n); return i >= 0 ? String(r[i] ?? "").trim() : ""; };
        // Category may arrive as a name or as a number
        let type = "";
        if (catIdx >= 0) {
          const raw = String(r[catIdx] ?? "").trim();
          const byName = categories.findIndex((c) => c.toLowerCase() === raw.toLowerCase());
          type = byName >= 0 ? byName + 1 : Number(raw) || "";
        }
        return {
          name: get("name"), price: Number(get("price")), mrp: Number(get("mrp") || 0),
          purchaseRate: Number(get("purchaseRate") || 0), type, brand: get("brand"),
          sku: get("sku"), barcode: get("barcode"), hsn: get("hsn"),
          unit: UNITS.includes(get("unit")) ? get("unit") : "pcs",
          stock: Number(get("stock") || 0),
          trackStock: /^(yes|true|1)$/i.test(get("trackStock")),
          lowStockAlert: Number(get("lowStockAlert") || 0),
          taxRate: Number(get("taxRate") || 0),
          isAvailable: !/^(no|false|0)$/i.test(get("isAvailable")),
          description: get("description"),
        };
      });
      const res = await productsAPI.importRows({ rows: payload });
      setImportReport(res);
      flash(`Imported — ${res.created} added, ${res.updated} updated${res.failed ? `, ${res.failed} skipped` : ""}`,
            res.failed ? "err" : "ok");
      await onChanged();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ""; }
  };

  const bulkDef = BULK_ACTIONS.find((a) => a.id === bulk.action);

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="bg-white rounded-xl border-2 border-gray-200 p-3 space-y-3">
        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <HiSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 pointer-events-none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, SKU, barcode or brand…"
              className="w-full h-11 pl-10 pr-3 border-2 border-gray-200 rounded-lg text-sm focus:border-coffee focus:ring-2 focus:ring-coffee/20 outline-none"
            />
          </div>
          <Select value={fCat} onChange={setFCat} label="All categories"
            options={categories.map((c, i) => ({ value: String(i + 1), label: c }))} />
          <Select value={fBrand} onChange={setFBrand} label="All brands"
            options={brandOptions} />
          <Select value={fStock} onChange={setFStock} label="Any stock"
            options={[
              { value: "tracked", label: "Stock tracked" },
              { value: "untracked", label: "Not tracked" },
              { value: "low", label: "Low stock" },
              { value: "out", label: "Out of stock" },
            ]} />
          <Select value={fAvail} onChange={setFAvail} label="Any status"
            options={[{ value: "yes", label: "Available" }, { value: "no", label: "Unavailable" }]} />
          <Select value={fPhoto} onChange={setFPhoto} label="Photo / code"
            options={[
              { value: "yes", label: "With photo" },
              { value: "no", label: "No photo" },
              { value: "nocode", label: "No product code" },
              { value: "dup", label: `Duplicates${dupTotal ? ` (${dupTotal} extra)` : ""}` },
            ]} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <button
              onClick={() => setEditing({ ...EMPTY_PRODUCT, type: fCat || "" })}
              className="h-11 px-4 rounded-lg bg-coffee text-white font-bold text-sm hover:bg-coffee-dark transition flex items-center gap-1.5"
            >
              <HiPlus className="w-5 h-5" /> Add product
            </button>
          )}
          <button onClick={exportCsv}
            className="h-11 px-3.5 rounded-lg border-2 border-gray-200 bg-white text-gray-700 font-bold text-sm hover:border-coffee transition flex items-center gap-1.5">
            <HiDownload className="w-4 h-4" /> Export CSV
          </button>
          {canManage && (
            <>
              <button onClick={() => fileRef.current?.click()} disabled={busy}
                className="h-11 px-3.5 rounded-lg border-2 border-gray-200 bg-white text-gray-700 font-bold text-sm hover:border-coffee transition flex items-center gap-1.5 disabled:opacity-50">
                <HiUpload className="w-4 h-4" /> Import CSV
              </button>
              <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden"
                onChange={(e) => importCsv(e.target.files?.[0])} />
            </>
          )}
          <button onClick={downloadExcel} disabled={busy}
            className="h-11 px-3.5 rounded-lg border-2 border-green-200 bg-green-50 text-green-800 font-bold text-sm hover:border-green-500 transition flex items-center gap-1.5 disabled:opacity-50">
            <HiDownload className="w-4 h-4" /> Download Excel
          </button>
          {canManage && (
            <>
              <button onClick={() => excelRef.current?.click()} disabled={busy}
                className="h-11 px-3.5 rounded-lg bg-green-700 text-white font-bold text-sm hover:bg-green-800 transition flex items-center gap-1.5 disabled:opacity-50">
                <HiUpload className="w-4 h-4" /> {busy ? "Working…" : "Sync from Excel"}
              </button>
              <input ref={excelRef} type="file" className="hidden"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={(e) => syncExcel(e.target.files?.[0])} />
              <button onClick={autoImages} disabled={busy || imgJob?.running}
                className="h-11 px-3.5 rounded-lg border-2 border-gray-200 bg-white text-gray-700 font-bold text-sm hover:border-coffee transition flex items-center gap-1.5 disabled:opacity-50">
                <HiPhotograph className="w-4 h-4" />
                {imgJob?.running ? `Photos ${imgJob.done || 0}/${imgJob.total || "…"}` : "Auto photos"}
              </button>
            </>
          )}
          {canManage && fPhoto === "dup" && dupTotal > 0 && (
            <button onClick={selectExtraCopies}
              className="h-11 px-3.5 rounded-lg border-2 border-red-200 bg-red-50 text-red-700 font-bold text-sm hover:bg-red-100">
              Tick extra copies ({dupTotal})
            </button>
          )}
          <span className="ml-auto text-sm text-gray-500 tnum">
            {filtered.length} of {products.length}
          </span>
        </div>

        {importReport?.errors?.length > 0 && (
          <div className="bg-amber-50 border-2 border-amber-200 rounded-lg p-3">
            <p className="text-[13px] font-bold text-amber-800 mb-1">
              {importReport.failed ? `${importReport.failed} row${importReport.failed === 1 ? "" : "s"} skipped` : "Saved, with notes"}
            </p>
            <ul className="text-[12px] text-amber-700 space-y-0.5 max-h-32 overflow-y-auto">
              {importReport.errors.map((e, i) => <li key={i}>Row {e.row}: {e.error}</li>)}
            </ul>
          </div>
        )}
      </div>

      {/* Bulk bar */}
      {canManage && selected.size > 0 && (
        <div className="sticky top-[112px] z-20 bg-coffee text-white rounded-xl p-3 flex flex-wrap items-center gap-2 shadow-lg">
          <span className="font-bold text-sm tnum">{selected.size} selected</span>
          <select
            value={bulk.action}
            onChange={(e) => setBulk({ action: e.target.value, value: "" })}
            className="h-10 px-2 rounded-lg text-sm text-gray-800 font-semibold border-2 border-white/30 bg-white"
          >
            <option value="">Choose an action…</option>
            {BULK_ACTIONS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>

          {bulkDef?.needs === "category" && (
            <select value={bulk.value} onChange={(e) => setBulk({ ...bulk, value: e.target.value })}
              className="h-10 px-2 rounded-lg text-sm text-gray-800 font-semibold bg-white">
              <option value="">Category…</option>
              {categories.map((c, i) => <option key={c} value={i + 1}>{c}</option>)}
            </select>
          )}
          {bulkDef?.needs === "brand" && (
            <select value={bulk.value} onChange={(e) => setBulk({ ...bulk, value: e.target.value })}
              className="h-10 px-2 rounded-lg text-sm text-gray-800 font-semibold bg-white">
              <option value="">No brand</option>
              {brands.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          )}
          {(bulkDef?.needs === "percent" || bulkDef?.needs === "number") && (
            <input
              type="number" value={bulk.value}
              onChange={(e) => setBulk({ ...bulk, value: e.target.value })}
              placeholder={bulkDef.needs === "percent" ? "e.g. 10 or -5" : "e.g. 10"}
              className="h-10 w-32 px-2 rounded-lg text-sm text-gray-800 font-semibold bg-white tnum"
            />
          )}

          <button onClick={runBulk} disabled={!bulk.action || busy}
            className="h-10 px-4 rounded-lg bg-white text-coffee-dark font-bold text-sm disabled:opacity-40">
            Apply
          </button>
          <button onClick={() => { setSelected(new Set()); setBulk({ action: "", value: "" }); }}
            className="h-10 px-3 rounded-lg bg-white/15 font-bold text-sm">
            Clear
          </button>
        </div>
      )}

      {/* List */}
      <div className="bg-white rounded-xl border-2 border-gray-200 overflow-hidden">
        {loading && products.length === 0 ? (
          <div className="p-10 text-center text-gray-400">
            <div className="w-8 h-8 border-4 border-coffee border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            Loading products…
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-gray-500 font-semibold">No products match these filters</p>
            {(search || fCat || fBrand || fStock || fAvail) && (
              <button onClick={() => { setSearch(""); setFCat(""); setFBrand(""); setFStock(""); setFAvail(""); }}
                className="mt-3 h-10 px-4 rounded-lg border-2 border-gray-200 font-bold text-sm hover:border-coffee">
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Desktop table */}
            <table className="w-full hidden lg:table">
              <thead className="bg-gray-50 border-b-2 border-gray-200">
                <tr className="text-left text-[11px] font-bold text-gray-500 uppercase tracking-wide">
                  {canManage && (
                    <th className="p-3 w-10">
                      <input type="checkbox" checked={allShownSelected} onChange={toggleAll}
                        className="w-5 h-5 accent-coffee cursor-pointer" />
                    </th>
                  )}
                  <th className="p-3">Product</th>
                  <th className="p-3">Category</th>
                  <th className="p-3">Brand</th>
                  <th className="p-3 text-right">Cost</th>
                  <th className="p-3 text-right">Price</th>
                  <th className="p-3 text-right">Margin</th>
                  <th className="p-3 text-right">Stock</th>
                  <th className="p-3 text-center">Sale</th>
                  <th className="p-3 w-24"></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => {
                  const st = stockState(p, shopLimit);
                  const m = margin(p.price, p.purchaseRate);
                  return (
                    <tr key={p.id} className={`border-b border-gray-100 hover:bg-amber-50/40 ${selected.has(p.id) ? "bg-coffee/5" : ""}`}>
                      {canManage && (
                        <td className="p-3">
                          <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggleOne(p.id)}
                            className="w-5 h-5 accent-coffee cursor-pointer" />
                        </td>
                      )}
                      <td className="p-3">
                        <p className="font-bold text-[14px] text-gray-900">
                          {p.name}
                          {dupCount(p) > 1 && (
                            <span className="ml-1.5 align-middle px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[11px] font-bold">×{dupCount(p)} same</span>
                          )}
                        </p>
                        <p className="text-[12px] text-gray-400 tnum">
                          {p.sku || "no SKU"}{p.barcode ? ` · ${p.barcode}` : ""} · {p.unit || "pcs"}
                          {p.variants?.length > 0 && ` · ${p.variants.length} variants`}
                        </p>
                      </td>
                      <td className="p-3 text-[13px] text-gray-600">{catName(p.type)}</td>
                      <td className="p-3 text-[13px] text-gray-600">{p.brand || <span className="text-gray-300">—</span>}</td>
                      <td className="p-3 text-right text-[13px] text-gray-600 tnum">{p.purchaseRate ? `₹${p.purchaseRate}` : "—"}</td>
                      <td className="p-3 text-right text-[15px] font-bold text-coffee-dark tnum">₹{p.price}</td>
                      <td className="p-3 text-right text-[13px] tnum">
                        {m === null ? <span className="text-gray-300">—</span>
                          : <span className={m < 0 ? "text-red-600 font-bold" : m < 20 ? "text-orange-600" : "text-green-700"}>{m}%</span>}
                      </td>
                      <td className="p-3 text-right">
                        <span className={`inline-block px-2 py-1 rounded-md text-[11px] font-bold ${st.tone} tnum`}>
                          {p.trackStock ? `${p.stock || 0} ${p.unit || ""}` : st.label}
                        </span>
                      </td>
                      <td className="p-3 text-center">
                        <button onClick={() => canManage && toggleAvailable(p)} disabled={!canManage}
                          className={`w-12 h-7 rounded-full transition relative ${p.isAvailable === false ? "bg-gray-300" : "bg-green-500"} disabled:opacity-50`}
                          title={p.isAvailable === false ? "Hidden from POS" : "Shown in POS"}>
                          <span className={`absolute top-1 w-5 h-5 bg-white rounded-full transition-all ${p.isAvailable === false ? "left-1" : "left-6"}`} />
                        </button>
                      </td>
                      <td className="p-3">
                        {canManage && (
                          <div className="flex gap-1 justify-end">
                            <button onClick={() => setEditing({ ...p })} title="Edit"
                              className="w-9 h-9 flex items-center justify-center rounded-lg text-gray-500 hover:bg-coffee/10 hover:text-coffee transition">
                              <HiPencil className="w-4 h-4" />
                            </button>
                            <button onClick={() => remove(p)} title="Delete"
                              className="w-9 h-9 flex items-center justify-center rounded-lg text-red-400 hover:bg-red-50 hover:text-red-600 transition">
                              <HiTrash className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Mobile cards */}
            <div className="lg:hidden divide-y divide-gray-100">
              {filtered.map((p) => {
                const st = stockState(p, shopLimit);
                return (
                  <div key={p.id} className={`p-3 ${selected.has(p.id) ? "bg-coffee/5" : ""}`}>
                    <div className="flex items-start gap-2.5">
                      {canManage && (
                        <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggleOne(p.id)}
                          className="w-5 h-5 accent-coffee mt-1 flex-shrink-0" />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="font-bold text-[15px] text-gray-900 break-words">{p.name}</p>
                        <p className="text-[12px] text-gray-400">
                          {catName(p.type)}{p.brand ? ` · ${p.brand}` : ""}{p.sku ? ` · ${p.sku}` : ""}
                        </p>
                        <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                          <span className="text-[16px] font-extrabold text-coffee-dark tnum">₹{p.price}</span>
                          <span className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${st.tone} tnum`}>
                            {p.trackStock ? `${p.stock || 0} ${p.unit || ""}` : st.label}
                          </span>
                          {p.isAvailable === false && (
                            <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-gray-200 text-gray-600">Hidden</span>
                          )}
                        </div>
                      </div>
                      {canManage && (
                        <div className="flex flex-col gap-1">
                          <button onClick={() => setEditing({ ...p })}
                            className="w-10 h-10 flex items-center justify-center rounded-lg border-2 border-gray-200 text-gray-600">
                            <HiPencil className="w-4 h-4" />
                          </button>
                          <button onClick={() => remove(p)}
                            className="w-10 h-10 flex items-center justify-center rounded-lg border-2 border-red-100 text-red-500">
                            <HiTrash className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {editing && (
        <ProductForm
          initial={editing}
          categories={categories}
          brands={brands}
          products={products}
          canManage={canManage}
          onProductsChanged={onChanged}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => { setEditing(null); flash(msg); await onChanged(); }}
          setError={setError}
        />
      )}
    </div>
  );
}

function Select({ value, onChange, label, options }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-11 px-3 border-2 border-gray-200 rounded-lg text-sm font-semibold text-gray-700 bg-white focus:border-coffee outline-none"
    >
      <option value="">{label}</option>
      {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
    </select>
  );
}

// ===========================================================================
// PRODUCT FORM — every field, in one place
// ===========================================================================
function ProductForm({ initial, categories, brands, products = [], canManage, onProductsChanged, onClose, onSaved, setError }) {
  const isEdit = Boolean(initial.id);
  const [f, setF] = useState(() => ({
    ...EMPTY_PRODUCT,
    ...initial,
    price: initial.price ?? "",
    mrp: initial.mrp || "",
    purchaseRate: initial.purchaseRate || "",
    stock: initial.stock ?? "",
    lowStockAlert: initial.lowStockAlert || "",
    taxRate: initial.taxRate || "",
    type: initial.type ? String(initial.type) : "",
    variants: initial.variants?.map((v) => ({ ...v })) || [],
  }));
  const [saving, setSaving] = useState(false);
  const [fieldErr, setFieldErr] = useState({});
  const [newBrand, setNewBrand] = useState("");
  const nameRef = useRef(null);

  useEffect(() => { const t = setTimeout(() => nameRef.current?.focus(), 80); return () => clearTimeout(t); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (k, v) => { setF((p) => ({ ...p, [k]: v })); setFieldErr((p) => ({ ...p, [k]: undefined })); };

  const m = margin(f.price, f.purchaseRate);

  // Subs of the chosen category: from its products + subs saved with no products yet
  const [savedSubs, setSavedSubs] = useState({});
  const loadSavedSubs = useCallback(() => {
    productsAPI.subs.list().then((r) => setSavedSubs(r?.subs || r?.data?.subs || {})).catch(() => {});
  }, []);
  useEffect(() => { loadSavedSubs(); }, [loadSavedSubs, products]);
  const catName = f.type ? categories[Number(f.type) - 1] : "";
  const catSubs = useMemo(() => {
    const out = [];
    const add = (b) => { const t = String(b || "").trim(); if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t); };
    (savedSubs[catName] || []).forEach((x) => add(x.name || x));
    products.filter((p) => Number(p.type) === Number(f.type)).forEach((p) => add(p.brand));
    return out.sort((a, b) => a.localeCompare(b));
  }, [savedSubs, catName, products, f.type]);

  const validate = () => {
    const e = {};
    if (!String(f.name).trim()) e.name = "Name is required";
    if (f.price === "" || Number(f.price) < 0 || !Number.isFinite(Number(f.price))) e.price = "Enter a selling price";
    if (!f.type) e.type = "Pick a category";
    if (f.mrp && Number(f.mrp) > 0 && Number(f.price) > Number(f.mrp)) e.mrp = "Price is above MRP";
    f.variants.forEach((v, i) => {
      if (!String(v.name).trim() || v.price === "" || !Number.isFinite(Number(v.price))) {
        e[`variant${i}`] = "Variant needs a name and a price";
      }
    });
    setFieldErr(e);
    return Object.keys(e).length === 0;
  };

  const save = async () => {
    if (!validate()) return;
    setSaving(true);
    try {
      const body = {
        name: String(f.name).trim(),
        price: Number(f.price),
        mrp: Number(f.mrp || 0),
        purchaseRate: Number(f.purchaseRate || 0),
        type: Number(f.type),
        brand: String(f.brand || "").trim(),
        sku: String(f.sku || "").trim(),
        barcode: String(f.barcode || "").trim(),
        hsn: String(f.hsn || "").trim(),
        unit: f.unit || "pcs",
        description: String(f.description || "").trim(),
        imageUrl: String(f.imageUrl || "").trim(),
        imageQuery: String(f.imageQuery || "").trim(),
        isAvailable: f.isAvailable !== false,
        favorite: Boolean(f.favorite),
        trackStock: Boolean(f.trackStock),
        stock: Number(f.stock || 0),
        lowStockAlert: Number(f.lowStockAlert || 0),
        taxRate: Number(f.taxRate || 0),
        variants: f.variants
          .filter((v) => String(v.name).trim())
          .map((v) => ({ name: String(v.name).trim(), price: Number(v.price), sku: String(v.sku || "").trim(), isAvailable: v.isAvailable !== false })),
      };

      // A brand typed into the box is added to the shop list too, so it shows
      // up in the filters and on the next product.
      const typed = body.brand;
      if (typed && !brands.includes(typed)) {
        await productsAPI.updateBrands({ brands: [...brands, typed] }).catch(() => {});
      }

      if (isEdit) await productsAPI.update(initial.id, body);
      else await productsAPI.create(body);

      onSaved(isEdit ? `${body.name} updated` : `${body.name} added`);
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  const addVariant = () => setF((p) => ({ ...p, variants: [...p.variants, { name: "", price: p.price || "", sku: "", isAvailable: true }] }));
  const setVariant = (i, k, v) => setF((p) => ({ ...p, variants: p.variants.map((x, j) => (j === i ? { ...x, [k]: v } : x)) }));
  const delVariant = (i) => setF((p) => ({ ...p, variants: p.variants.filter((_, j) => j !== i) }));

  const baseInput = (bad) =>
    `h-11 px-3 border-2 rounded-lg text-sm outline-none transition ${
      bad ? "border-red-300 bg-red-50 focus:border-red-500" : "border-gray-200 focus:border-coffee focus:ring-2 focus:ring-coffee/20"
    }`;
  const inputCls = (bad) => `w-full ${baseInput(bad)}`;

  return (
    <div className="fixed inset-0 z-50 bg-gray-100">
      <div className="h-[100dvh] w-full flex flex-col overflow-hidden">
        <div className="flex-shrink-0 bg-coffee-dark text-cream px-4 py-3 flex items-center justify-between">
          <h2 className="text-lg font-bold">{isEdit ? "Edit product" : "Add product"}</h2>
          <button onClick={onClose} className="w-10 h-10 flex items-center justify-center rounded-lg hover:bg-white/10">
            <HiX className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        <div className="lg:w-[600px] lg:flex-shrink-0 lg:overflow-y-auto bg-white p-4 space-y-5 lg:border-r-2 border-gray-200">
          {/* Basics */}
          <Section title="Basics">
            <Field label="Product name" required error={fieldErr.name} className="sm:col-span-2">
              <input ref={nameRef} value={f.name} onChange={(e) => set("name", e.target.value)}
                placeholder="e.g. Karupatti Coffee" className={inputCls(fieldErr.name)} />
            </Field>
            <Field label="Category" required error={fieldErr.type}>
              <select value={f.type} onChange={(e) => set("type", e.target.value)} className={inputCls(fieldErr.type)}>
                <option value="">Choose…</option>
                {categories.map((c, i) => <option key={c} value={i + 1}>{c}</option>)}
              </select>
            </Field>
            <Field label="Sub / brand" hint={f.type ? "Pick a sub of this category, or type a new one" : "Pick a category first"}>
              <input list="sub-list" value={f.brand} onChange={(e) => set("brand", e.target.value)}
                placeholder={f.type ? "e.g. 120ml / Coca-Cola" : "—"} className={inputCls(false)} />
              <datalist id="sub-list">
                {[...new Set([...catSubs, ...brands])].map((b) => <option key={b} value={b} />)}
              </datalist>
            </Field>
          </Section>

          {/* Pricing */}
          <Section title="Pricing">
            <Field label="Selling price" required error={fieldErr.price}>
              <input type="number" inputMode="decimal" value={f.price} onChange={(e) => set("price", e.target.value)}
                placeholder="0" className={`${inputCls(fieldErr.price)} tnum`} />
            </Field>
            <Field label="Cost / purchase rate" hint="Used for margin and stock value">
              <input type="number" inputMode="decimal" value={f.purchaseRate} onChange={(e) => set("purchaseRate", e.target.value)}
                placeholder="0" className={`${inputCls(false)} tnum`} />
            </Field>
            <Field label="MRP" error={fieldErr.mrp}>
              <input type="number" inputMode="decimal" value={f.mrp} onChange={(e) => set("mrp", e.target.value)}
                placeholder="0" className={`${inputCls(fieldErr.mrp)} tnum`} />
            </Field>
            <Field label="GST %" hint="0 = use the shop rate">
              <input type="number" inputMode="decimal" value={f.taxRate} onChange={(e) => set("taxRate", e.target.value)}
                placeholder="0" className={`${inputCls(false)} tnum`} />
            </Field>
            {m !== null && (
              <div className="sm:col-span-2 flex items-center gap-2 text-sm">
                <span className="text-gray-500">Margin</span>
                <span className={`font-extrabold tnum ${m < 0 ? "text-red-600" : m < 20 ? "text-orange-600" : "text-green-700"}`}>
                  {m}%
                </span>
                <span className="text-gray-400 tnum">
                  (₹{(Number(f.price) - Number(f.purchaseRate)).toFixed(2)} per {f.unit || "pcs"})
                </span>
                {m < 0 && <span className="text-red-600 font-bold">— selling below cost</span>}
              </div>
            )}
          </Section>

          {/* Identification */}
          <Section title="Identification">
            <Field label="SKU / item code" hint="Leave empty — POS gives the next code">
              <input value={f.sku} onChange={(e) => set("sku", e.target.value)} placeholder="auto, e.g. TEA-019" className={inputCls(false)} />
            </Field>
            <Field label="Barcode" hint="Scanner types this straight into search">
              <input value={f.barcode} onChange={(e) => set("barcode", e.target.value)} placeholder="e.g. 8901234567890" className={`${inputCls(false)} tnum`} />
            </Field>
            <Field label="Unit">
              <select value={f.unit} onChange={(e) => set("unit", e.target.value)} className={inputCls(false)}>
                {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </Field>
            <Field label="HSN code" hint="For GST filing">
              <input value={f.hsn} onChange={(e) => set("hsn", e.target.value)} placeholder="e.g. 0902" className={`${inputCls(false)} tnum`} />
            </Field>
          </Section>

          {/* Stock */}
          <Section title="Stock">
            <div className="sm:col-span-2">
              <label className="flex items-center gap-3 p-3 rounded-lg border-2 border-gray-200 cursor-pointer hover:border-coffee/40">
                <input type="checkbox" checked={!!f.trackStock} onChange={(e) => set("trackStock", e.target.checked)}
                  className="w-5 h-5 accent-coffee" />
                <span>
                  <span className="block text-sm font-bold text-gray-800">Track stock for this product</span>
                  <span className="block text-[12px] text-gray-500">
                    Leave off for made-to-order items like tea and coffee. Turn on for packets, bottles and anything you count.
                  </span>
                </span>
              </label>
            </div>
            {f.trackStock && (
              <>
                <Field label="Current stock">
                  <input type="number" inputMode="numeric" value={f.stock} onChange={(e) => set("stock", e.target.value)}
                    placeholder="0" className={`${inputCls(false)} tnum`} />
                </Field>
                <Field label="Low-stock alert at" hint="0 = use the shop-wide level">
                  <input type="number" inputMode="numeric" value={f.lowStockAlert} onChange={(e) => set("lowStockAlert", e.target.value)}
                    placeholder="0" className={`${inputCls(false)} tnum`} />
                </Field>
              </>
            )}
          </Section>

          {/* Variants */}
          <Section title="Variants" full
            action={
              <button onClick={addVariant} className="h-9 px-3 rounded-lg border-2 border-gray-200 text-[13px] font-bold text-gray-700 hover:border-coffee flex items-center gap-1">
                <HiPlus className="w-4 h-4" /> Add variant
              </button>
            }
          >
            {f.variants.length === 0 ? (
              <p className="text-[13px] text-gray-400 sm:col-span-2">
                No variants. Add them for sizes like Half / Full or Small / Large — each gets its own price.
              </p>
            ) : (
              <div className="sm:col-span-2 space-y-2">
                {f.variants.map((v, i) => (
                  <div key={i} className="flex flex-wrap gap-2 items-start">
                    <input value={v.name} onChange={(e) => setVariant(i, "name", e.target.value)} placeholder="Name (e.g. Large)"
                      className={`${baseInput(fieldErr[`variant${i}`])} flex-1 min-w-[130px]`} />
                    <input type="number" inputMode="decimal" value={v.price} onChange={(e) => setVariant(i, "price", e.target.value)}
                      placeholder="Price" className={`${baseInput(fieldErr[`variant${i}`])} w-24 tnum`} />
                    <input value={v.sku || ""} onChange={(e) => setVariant(i, "sku", e.target.value)} placeholder="SKU"
                      className={`${baseInput(false)} w-28`} />
                    <button onClick={() => delVariant(i)}
                      className="w-11 h-11 flex items-center justify-center rounded-lg border-2 border-red-100 text-red-500 hover:bg-red-50">
                      <HiTrash className="w-4 h-4" />
                    </button>
                    {fieldErr[`variant${i}`] && <p className="w-full text-[12px] text-red-600 font-semibold">{fieldErr[`variant${i}`]}</p>}
                  </div>
                ))}
              </div>
            )}
          </Section>

          {/* Extras */}
          <Section title="Extras">
            <Field label="Image" className="sm:col-span-2">
              <ImageUpload value={f.imageUrl} query={f.imageQuery || f.name} onChange={(url) => set("imageUrl", url)} />
            </Field>
            <Field label="Photo search words" hint="English words to find a photo, e.g. jaggery tea" className="sm:col-span-2">
              <input value={f.imageQuery || ""} onChange={(e) => set("imageQuery", e.target.value)}
                placeholder="empty = uses the product name" className={inputCls(false)} />
            </Field>
            <Field label="Description" className="sm:col-span-2">
              <textarea value={f.description} onChange={(e) => set("description", e.target.value)} rows={2}
                placeholder="Shown on the product, optional"
                className="w-full px-3 py-2 border-2 border-gray-200 rounded-lg text-sm focus:border-coffee focus:ring-2 focus:ring-coffee/20 outline-none" />
            </Field>
            <div className="sm:col-span-2">
              <label className="flex items-center gap-3 p-3 rounded-lg border-2 border-gray-200 cursor-pointer hover:border-coffee/40">
                <input type="checkbox" checked={f.isAvailable !== false} onChange={(e) => set("isAvailable", e.target.checked)}
                  className="w-5 h-5 accent-coffee" />
                <span className="text-sm font-bold text-gray-800">Show in the POS</span>
              </label>
            </div>
            <div className="sm:col-span-2">
              <label className="flex items-center gap-3 p-3 rounded-lg border-2 border-gray-200 cursor-pointer hover:border-amber-400">
                <input type="checkbox" checked={Boolean(f.favorite)} onChange={(e) => set("favorite", e.target.checked)}
                  className="w-5 h-5 accent-amber-500" />
                <span className="text-sm font-bold text-gray-800">Favourite (shows under ⭐ Favourites filter on every counter)</span>
              </label>
            </div>
          </Section>
        </div>

        <div className="flex-1 min-w-0 lg:overflow-y-auto p-4">
          <CategoryBrowser
            categories={categories}
            products={products}
            typeNum={Number(f.type) || 0}
            subs={catSubs}
            sub={f.brand}
            onPickSub={(v) => set("brand", v)}
            currentId={initial.id}
            canManage={canManage}
            onMoved={async () => { await onProductsChanged?.(); loadSavedSubs(); }}
            setError={setError}
          />
        </div>
        </div>

        <div className="flex-shrink-0 border-t-2 border-gray-200 bg-white p-3 flex gap-2">
          <button onClick={onClose} disabled={saving}
            className="w-[120px] h-12 rounded-xl border-2 border-gray-200 font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-40">
            Cancel
          </button>
          <button onClick={save} disabled={saving}
            className="flex-1 lg:flex-none lg:w-[460px] h-12 rounded-xl bg-coffee hover:bg-coffee-dark text-white font-extrabold transition disabled:opacity-50 flex items-center justify-center gap-2">
            {saving && <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />}
            {isEdit ? "Save changes" : "Add product"}
          </button>
        </div>
      </div>
    </div>
  );
}


// ===========================================================================
// Beside the product form: the chosen category's products, by sub, and every
// other product (any category / sub) that can be moved into it.
// ===========================================================================
function CategoryBrowser({ categories, products, typeNum, subs, sub, onPickSub, currentId, canManage, onMoved, setError }) {
  const [view, setView] = useState(null);       // null = All, "" = No sub, name = sub
  const [picked, setPicked] = useState(() => new Set());
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const cat = typeNum ? categories[typeNum - 1] : "";
  const lc = (t) => String(t || "").trim().toLowerCase();

  // Follow the Sub box: a known sub → show it; empty → All
  useEffect(() => {
    const hit = subs.find((x) => lc(x) === lc(sub));
    setView((v) => (hit ? hit : v === "" && !lc(sub) ? "" : null));
  }, [sub, subs, typeNum]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPicked(new Set()); }, [view, typeNum]);

  if (!cat) {
    return (
      <div className="h-full min-h-[200px] flex items-center justify-center rounded-xl border-2 border-dashed border-gray-300 text-gray-400 text-sm font-semibold p-6 text-center">
        Pick a category on the left — its products and subs show here.
      </div>
    );
  }

  const idOf = (p) => p._id || p.id;
  const subName = (p) => subs.find((x) => lc(x) === lc(p.brand)) || String(p.brand || "").trim();
  const inCat = products.filter((p) => Number(p.type) === typeNum).sort((a, b) => a.name.localeCompare(b.name));
  const inView = (p) => Number(p.type) === typeNum && (view === null || lc(p.brand) === lc(view));
  const shown = inCat.filter(inView);
  const qq = lc(q);
  const others = products
    .filter((p) => !inView(p))
    .filter((p) => !qq || lc(p.name).includes(qq) || lc(categories[p.type - 1]).includes(qq) || lc(p.brand).includes(qq))
    .sort((a, b) => (Number(a.type) === typeNum) - (Number(b.type) === typeNum) || (a.type - b.type) || a.name.localeCompare(b.name));
  const count = (v) => inCat.filter((p) => (v === "" ? !String(p.brand || "").trim() : lc(p.brand) === lc(v))).length;
  const target = view === null ? cat : `${cat} › ${view || "No sub"}`;

  const pick = (v) => {
    setView(v);
    if (v !== null) onPickSub(v);
  };
  const toggle = (id) => setPicked((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allPicked = others.length > 0 && others.every((p) => picked.has(idOf(p)));
  const move = async () => {
    const ids = others.filter((p) => picked.has(idOf(p))).map(idOf);
    if (!ids.length) return;
    setBusy(true); setNote(null);
    try {
      await productsAPI.subs.assign(ids, view, cat);   // view null → keep their sub, only change category
      setPicked(new Set());
      await onMoved();
      setNote({ ok: true, text: `${ids.length} product${ids.length === 1 ? "" : "s"} moved to ${target}` });
    } catch (err) {
      setNote({ ok: false, text: err.message || "Could not move" });
      setError(err.message);
    } finally { setBusy(false); }
  };

  const chip = (active) => `h-9 px-3 rounded-lg border-2 text-sm font-semibold transition ${active ? "bg-coffee border-coffee text-white" : "bg-white border-gray-200 text-gray-800 hover:border-coffee/50"}`;
  const tag = (text, strong) => (
    <span className={`inline-block max-w-[160px] truncate px-2 py-0.5 rounded-md text-[12px] font-bold ${strong ? "bg-green-600 text-white" : "bg-gray-100 text-gray-600"}`}>{text}</span>
  );

  return (
    <div className="space-y-4">
      {note && (
        <div className={`px-3 py-2 rounded-lg text-sm font-bold ${note.ok ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"}`}>
          {note.ok ? "✓" : "⚠"} {note.text}
        </div>
      )}

      <div>
        <p className="text-[12px] font-bold text-gray-500 uppercase mb-1.5">{cat} — subs</p>
        <div className="flex flex-wrap gap-1.5">
          <button onClick={() => pick(null)} className={chip(view === null)}>All · {inCat.length}</button>
          {subs.map((x) => (
            <button key={x} onClick={() => pick(x)} className={chip(view !== null && lc(view) === lc(x))}>{x} · {count(x)}</button>
          ))}
          {count("") > 0 && <button onClick={() => pick("")} className={chip(view === "")}>No sub · {count("")}</button>}
        </div>
        <p className="text-[11px] text-gray-400 mt-1">Clicking a sub also puts it in the Sub box of this product.</p>
      </div>

      {/* In the chosen category / sub */}
      <div>
        <p className="text-[12px] font-bold text-gray-500 uppercase mb-1.5">In {target} ({shown.length})</p>
        <div className="max-h-[300px] overflow-y-auto rounded-lg border-2 border-coffee/30 bg-white divide-y divide-gray-100">
          {shown.map((p) => (
            <div key={idOf(p)} className={`flex items-center gap-2 px-2.5 py-1.5 ${idOf(p) === currentId ? "bg-amber-50" : ""}`}>
              <span className="flex-1 min-w-0 text-sm font-semibold text-gray-800 truncate">
                {p.name}{idOf(p) === currentId && <span className="text-amber-600"> (this one)</span>}
              </span>
              <span className="text-[12px] text-gray-400 tnum">₹{p.price}</span>
              <span className="w-[160px] text-right">{subName(p) ? tag(subName(p), true) : <span className="text-[12px] text-gray-300">no sub</span>}</span>
            </div>
          ))}
          {shown.length === 0 && <p className="p-3 text-sm text-gray-400">Nothing here yet — move products in from the list below.</p>}
        </div>
      </div>

      {/* Everything else */}
      <div>
        <div className="flex flex-wrap items-center gap-2 mb-1.5">
          {canManage && <input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(others.map(idOf)))} title="Tick all shown" className="w-4 h-4 accent-coffee" />}
          <p className="text-[12px] font-bold text-gray-500 uppercase flex-1">All other products ({others.length}) — tick to move into {target}</p>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name / category / sub…"
            className="h-9 px-3 border-2 border-gray-200 rounded-lg text-sm focus:border-coffee outline-none bg-white w-56" />
          {canManage && (
            <button onClick={move} disabled={busy || !picked.size}
              className="h-9 px-4 rounded-lg bg-coffee text-white font-extrabold text-sm disabled:opacity-40">
              {busy ? "Moving…" : `Move${picked.size ? ` ${picked.size}` : ""} here`}
            </button>
          )}
        </div>
        <div className="max-h-[420px] overflow-y-auto rounded-lg border-2 border-gray-200 bg-white divide-y divide-gray-100">
          {others.map((p) => {
            const id = idOf(p);
            const sameCat = Number(p.type) === typeNum;
            const where = `${categories[p.type - 1] || "?"}${String(p.brand || "").trim() ? ` › ${String(p.brand).trim()}` : ""}`;
            return (
              <label key={id} className={`flex items-center gap-2 px-2.5 py-1.5 ${canManage ? "cursor-pointer" : ""} ${picked.has(id) ? "bg-coffee/10" : ""}`}>
                {canManage && <input type="checkbox" checked={picked.has(id)} onChange={() => toggle(id)} className="w-4 h-4 accent-coffee flex-shrink-0" />}
                <span className="flex-1 min-w-0 text-sm font-semibold text-gray-800 truncate">{p.name}</span>
                <span className="text-[12px] text-gray-400 tnum flex-shrink-0">₹{p.price}</span>
                <span className="w-[200px] text-right flex-shrink-0">{tag(where, false)}{sameCat && <span className="sr-only"> same category</span>}</span>
              </label>
            );
          })}
          {others.length === 0 && <p className="p-3 text-sm text-gray-400">No other products{q ? " match" : ""}.</p>}
        </div>
      </div>
    </div>
  );
}

function Section({ title, children, action, full }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-[12px] font-bold text-coffee uppercase tracking-wide">{title}</h3>
        {action}
      </div>
      <div className={`grid gap-3 ${full ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2"}`}>{children}</div>
    </div>
  );
}

function Field({ label, children, required, error, hint, className = "" }) {
  return (
    <div className={className}>
      <label className="block text-[12px] font-bold text-gray-500 mb-1">
        {label}{required && <span className="text-red-500"> *</span>}
      </label>
      {children}
      {error ? (
        <p className="text-[12px] text-red-600 font-semibold mt-1">{error}</p>
      ) : hint ? (
        <p className="text-[11px] text-gray-400 mt-1">{hint}</p>
      ) : null}
    </div>
  );
}

// ===========================================================================
// CATEGORIES — rename, reorder, remove. A category's position decides which
// products sit in it, so every change here is staged and applied in one go.
// ===========================================================================
function CategoriesTab({ categories, products, canManage, onChanged, flash, setError }) {
  const [draft, setDraft] = useState(() => categories.map((name) => ({ key: name, name })));
  const [adding, setAdding] = useState("");
  const [saving, setSaving] = useState(false);
  const [reassign, setReassign] = useState(null); // { pending: [...], choices: {} }
  const [openCat, setOpenCat] = useState(null);     // category whose subs are open
  const [merging, setMerging] = useState(null);     // { from, into, sub } — turn a category into a sub of another
  const [mergeBusy, setMergeBusy] = useState(false);
  const doMerge = async () => {
    const { from, into, sub } = merging;
    if (!into) return;
    setMergeBusy(true);
    try {
      const r = await productsAPI.subs.merge(from, into, sub.trim() || from);
      setMerging(null);
      setOpenCat(into);
      await onChanged();
      await loadSubs();
      flash(`${from} is now a sub of ${into} (${r?.moved ?? 0} products moved)`);
    } catch (err) {
      setError(err.message);
    } finally { setMergeBusy(false); }
  };
  const [subsData, setSubsData] = useState({ subs: {}, others: {} });
  const loadSubs = useCallback(async () => {
    try { setSubsData(await productsAPI.subs.list()); } catch {}
  }, []);
  useEffect(() => { loadSubs(); }, [loadSubs, products]);

  // Re-sync when the server list changes under us
  useEffect(() => { setDraft(categories.map((name) => ({ key: name, name }))); setReassign(null); }, [categories]);

  const countFor = useCallback(
    (originalName) => {
      const idx = categories.indexOf(originalName);
      if (idx < 0) return 0;
      return products.filter((p) => Number(p.type) === idx + 1).length;
    },
    [categories, products]
  );

  const dirty = useMemo(() => {
    if (draft.length !== categories.length) return true;
    return draft.some((d, i) => d.name !== categories[i] || d.key !== categories[i]);
  }, [draft, categories]);

  const move = (i, dir) => {
    const j = i + dir;
    if (j < 0 || j >= draft.length) return;
    setDraft((prev) => {
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };
  const rename = (i, value) => setDraft((prev) => prev.map((d, j) => (j === i ? { ...d, name: value } : d)));
  const removeAt = (i) => setDraft((prev) => prev.filter((_, j) => j !== i));
  const add = () => {
    const name = adding.trim();
    if (!name) return;
    if (draft.some((d) => d.name.toLowerCase() === name.toLowerCase())) { flash("That category already exists", "err"); return; }
    setDraft((prev) => [...prev, { key: null, name }]);
    setAdding("");
  };

  const buildPayload = (choices = {}) => {
    const renames = {};
    for (const d of draft) {
      if (d.key && d.key !== d.name) renames[d.key] = d.name;
    }
    return {
      categories: draft.map((d) => d.name.trim()).filter(Boolean),
      renames,
      reassign: choices,
    };
  };

  const apply = async (choices = {}) => {
    const names = draft.map((d) => d.name.trim()).filter(Boolean);
    if (names.length === 0) { flash("Keep at least one category", "err"); return; }
    const lower = names.map((n) => n.toLowerCase());
    if (new Set(lower).size !== lower.length) { flash("Two categories have the same name", "err"); return; }

    setSaving(true);
    try {
      await productsAPI.updateCategories(buildPayload(choices));
      flash("Categories saved");
      setReassign(null);
      await onChanged();
    } catch (err) {
      // The server refuses rather than orphaning products, and tells us exactly
      // which categories still hold stock so the user can decide where they go.
      const pending = err.data?.needsReassign;
      if (err.status === 409 && Array.isArray(pending)) {
        setReassign({ pending, choices: Object.fromEntries(pending.map((p) => [p.category, ""])) });
      } else {
        setError(err.message);
      }
    } finally { setSaving(false); }
  };

  const reset = () => { setDraft(categories.map((name) => ({ key: name, name }))); setReassign(null); };

  return (
    <div className="space-y-3">
      <div className="bg-white rounded-xl border-2 border-gray-200 p-4">
        <h2 className="text-lg font-bold text-gray-900">Categories</h2>
        <p className="text-[13px] text-gray-500 mt-0.5">
          The order here is the order in the POS. Rename freely — products stay put. Moving or removing one
          moves its products too, so changes apply only when you press Save. Open a category (▶ Subs) to add,
          rename or delete its subs and choose which sub each product is in — those changes save straight away.
        </p>
      </div>

      <div className="bg-white rounded-xl border-2 border-gray-200 divide-y divide-gray-100">
        {draft.map((d, i) => {
          const count = countFor(d.key);
          const isOpen = openCat === d.key && d.key;
          const subCount = d.key ? (subsData.subs?.[d.key] || []).length : 0;
          return (
            <div key={`${d.key ?? "new"}-${i}`}>
            <div className="p-3 flex items-center gap-2">
              <span className="w-8 h-8 flex items-center justify-center rounded-lg bg-gray-100 text-[13px] font-bold text-gray-500 tnum flex-shrink-0">
                {i + 1}
              </span>
              <input
                value={d.name}
                onChange={(e) => rename(i, e.target.value)}
                disabled={!canManage}
                className="flex-1 min-w-0 h-11 px-3 border-2 border-gray-200 rounded-lg text-sm font-semibold focus:border-coffee focus:ring-2 focus:ring-coffee/20 outline-none disabled:bg-gray-50"
              />
              <span className="text-[12px] text-gray-400 tnum w-20 text-right flex-shrink-0 hidden sm:block">
                {d.key ? `${count} item${count === 1 ? "" : "s"}` : "new"}
              </span>
              {canManage && (
                <div className="flex gap-1 flex-shrink-0">
                  <button onClick={() => move(i, -1)} disabled={i === 0}
                    className="w-10 h-10 flex items-center justify-center rounded-lg border-2 border-gray-200 text-gray-500 disabled:opacity-30 hover:border-coffee">
                    <HiArrowUp className="w-4 h-4" />
                  </button>
                  <button onClick={() => move(i, 1)} disabled={i === draft.length - 1}
                    className="w-10 h-10 flex items-center justify-center rounded-lg border-2 border-gray-200 text-gray-500 disabled:opacity-30 hover:border-coffee">
                    <HiArrowDown className="w-4 h-4" />
                  </button>
                  <button onClick={() => removeAt(i)}
                    className="w-10 h-10 flex items-center justify-center rounded-lg border-2 border-red-100 text-red-500 hover:bg-red-50">
                    <HiTrash className="w-4 h-4" />
                  </button>
                </div>
              )}
              {d.key && (
                <button
                  onClick={() => setOpenCat(isOpen ? null : d.key)}
                  className={`h-10 px-3 rounded-lg border-2 text-[12px] font-bold flex-shrink-0 transition ${
                    isOpen ? "bg-coffee text-white border-coffee" : "border-gray-200 text-gray-600 hover:border-coffee"
                  }`}
                >
                  {isOpen ? "▼" : "▶"} Subs{subCount ? ` (${subCount})` : ""}
                </button>
              )}
              {d.key && canManage && categories.length > 1 && (
                <button
                  onClick={() => setMerging({ from: d.key, into: "", sub: d.key })}
                  disabled={dirty}
                  title={dirty ? "Save or undo the category changes first" : `Move ${d.key} under another category as a sub`}
                  className="h-10 px-3 rounded-lg border-2 border-gray-200 text-[12px] font-bold text-gray-600 hover:border-coffee flex-shrink-0 disabled:opacity-40"
                >
                  ↳ Make sub
                </button>
              )}
            </div>
            {isOpen && (
              <CategorySubsPanel
                category={d.key}
                typeNum={categories.indexOf(d.key) + 1}
                products={products}
                subs={subsData.subs?.[d.key] || []}
                others={subsData.others?.[d.key] || 0}
                canManage={canManage}
                onChanged={async () => { await onChanged(); await loadSubs(); }}
                flash={flash}
                setError={setError}
              />
            )}
            </div>
          );
        })}

        {canManage && (
          <div className="p-3 flex gap-2">
            <input
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
              placeholder="New category name"
              className="flex-1 h-11 px-3 border-2 border-dashed border-gray-300 rounded-lg text-sm focus:border-coffee outline-none"
            />
            <button onClick={add}
              className="h-11 px-4 rounded-lg bg-coffee text-white font-bold text-sm hover:bg-coffee-dark flex items-center gap-1.5">
              <HiPlus className="w-5 h-5" /> Add
            </button>
          </div>
        )}
      </div>

      {canManage && dirty && (
        <div className="sticky bottom-3 bg-coffee text-white rounded-xl p-3 flex items-center gap-3 shadow-lg">
          <p className="flex-1 text-sm font-semibold">Unsaved category changes</p>
          <button onClick={reset} className="h-11 px-4 rounded-lg bg-white/15 font-bold text-sm">Undo</button>
          <button onClick={() => apply()} disabled={saving}
            className="h-11 px-5 rounded-lg bg-white text-coffee-dark font-extrabold text-sm disabled:opacity-50">
            {saving ? "Saving…" : "Save categories"}
          </button>
        </div>
      )}

      {/* Turn a whole category into a sub of another one */}
      {merging && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4" onClick={() => !mergeBusy && setMerging(null)}>
          <div className="bg-white rounded-2xl w-full max-w-[480px] p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-gray-900 mb-1">Make &ldquo;{merging.from}&rdquo; a sub</h3>
            <p className="text-[13px] text-gray-500 mb-4">
              All {countFor(merging.from)} products of {merging.from} move into the category you pick, under one sub.
              The {merging.from} category is then removed.
            </p>
            <label className="block text-[12px] font-bold text-gray-500 mb-1">Move into category</label>
            <select value={merging.into} onChange={(e) => setMerging((m) => ({ ...m, into: e.target.value }))}
              className="w-full h-11 px-3 border-2 border-gray-200 rounded-lg text-sm font-semibold focus:border-coffee outline-none mb-3">
              <option value="">Choose…</option>
              {categories.filter((c) => c !== merging.from).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <label className="block text-[12px] font-bold text-gray-500 mb-1">Sub name</label>
            <input value={merging.sub} onChange={(e) => setMerging((m) => ({ ...m, sub: e.target.value }))}
              className="w-full h-11 px-3 border-2 border-gray-200 rounded-lg text-sm font-semibold focus:border-coffee outline-none" />
            {merging.into && (
              <p className="mt-3 text-sm font-bold text-coffee-dark">
                Result: {merging.into} › {merging.sub.trim() || merging.from}
              </p>
            )}
            <p className="mt-2 text-[12px] text-amber-700">Products that already had a sub inside {merging.from} all go into this one sub.</p>
            <div className="flex gap-2 mt-5">
              <button onClick={() => setMerging(null)} disabled={mergeBusy}
                className="flex-1 h-11 rounded-xl border-2 border-gray-200 font-bold text-gray-700">Cancel</button>
              <button onClick={doMerge} disabled={mergeBusy || !merging.into}
                className="flex-1 h-11 rounded-xl bg-coffee text-white font-extrabold disabled:opacity-40">
                {mergeBusy ? "Moving…" : "Make sub"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Where should the orphaned products go? */}
      {reassign && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4" onClick={() => setReassign(null)}>
          <div className="bg-white rounded-2xl w-full max-w-[520px] p-5 shadow-2xl max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-gray-900 mb-1">These categories still have products</h3>
            <p className="text-[13px] text-gray-500 mb-4">
              Nothing has been changed yet. Choose where each one&apos;s products should move, or cancel and keep the category.
            </p>
            <div className="space-y-3">
              {reassign.pending.map((p) => (
                <div key={p.category}>
                  <label className="block text-[13px] font-bold text-gray-700 mb-1">
                    {p.category} — {p.productCount} product{p.productCount === 1 ? "" : "s"}
                  </label>
                  <select
                    value={reassign.choices[p.category]}
                    onChange={(e) => setReassign((r) => ({ ...r, choices: { ...r.choices, [p.category]: e.target.value } }))}
                    className="w-full h-11 px-3 border-2 border-gray-200 rounded-lg text-sm font-semibold focus:border-coffee outline-none"
                  >
                    <option value="">Choose a category…</option>
                    {draft.map((d, i) => <option key={d.name} value={i}>{d.name}</option>)}
                  </select>
                </div>
              ))}
            </div>
            <div className="flex gap-2 mt-5">
              <button onClick={() => setReassign(null)}
                className="flex-1 h-12 rounded-xl border-2 border-gray-200 font-bold text-gray-700 hover:bg-gray-50">
                Cancel
              </button>
              <button
                onClick={() => apply(reassign.choices)}
                disabled={saving || Object.values(reassign.choices).some((v) => v === "")}
                className="flex-1 h-12 rounded-xl bg-coffee text-white font-extrabold disabled:opacity-40"
              >
                Move &amp; save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// SUBS INSIDE ONE CATEGORY — add / rename / delete, and pick each product's sub
// Click a sub → see its products (remove any) and add more from the rest.
// ===========================================================================
function CategorySubsPanel({ category, typeNum, products, subs, others, canManage, onChanged, flash, setError }) {
  const [newSub, setNewSub] = useState("");
  const [editing, setEditing] = useState(null);   // { from, to }
  const [view, setView] = useState(null);         // null = All, "" = Others, "<name>" = that sub
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [note, setNote] = useState(null);         // { ok, text } — shown right here

  // If the viewed sub disappears (renamed / deleted), fall back to All
  useEffect(() => {
    if (view && !subs.some((s) => s.name === view)) setView(null);
  }, [subs, view]);
  useEffect(() => { setPicked(new Set()); setQ(""); }, [view]);

  const subOf = (p) => {
    const b = (p.brand || "").trim();
    return subs.find((s) => s.name.toLowerCase() === b.toLowerCase())?.name || b;
  };
  const idOf = (p) => p._id || p.id;
  const inCat = useMemo(() => products.filter((p) => Number(p.type) === typeNum).sort((a, b) => a.name.localeCompare(b.name)),
    [products, typeNum]);
  const match = (p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase());

  const viewing = view !== null;
  const members = viewing ? inCat.filter((p) => subOf(p).toLowerCase() === view.toLowerCase()) : [];
  const candidates = viewing ? inCat.filter((p) => subOf(p).toLowerCase() !== view.toLowerCase()).filter(match) : [];
  const allRows = viewing ? [] : inCat.filter(match);
  const label = (v) => (v ? v : "No sub");

  const run = async (fn) => {
    setBusy(true);
    setNote(null);
    try { const r = await fn(); await onChanged(); return r ?? true; }
    catch (err) { setNote({ ok: false, text: err.message || "Could not save" }); setError(err.message); return false; }
    finally { setBusy(false); }
  };
  const say = (text) => { setNote({ ok: true, text }); flash(text); };

  const addSub = async () => {
    const name = newSub.trim();
    if (!name) return;
    if (subs.some((s) => s.name.toLowerCase() === name.toLowerCase())) { setNote({ ok: false, text: `"${name}" is already a sub in ${category}` }); return; }
    if (await run(() => productsAPI.subs.add(category, name))) { setNewSub(""); setView(null); say(`Sub "${name}" added — below, pick "${name}" for each product`); }
  };
  const renameSub = async () => {
    const to = (editing?.to || "").trim();
    const from = editing?.from;
    setEditing(null);
    if (!from || !to || to === from) return;
    if (await run(() => productsAPI.subs.rename(category, from, to))) { if (view === from) setView(to); say(`Renamed "${from}" to "${to}"`); }
  };
  const deleteSub = async (s) => {
    if (!confirm(`Delete sub "${s.name}" from ${category}?${s.count ? ` Its ${s.count} product${s.count === 1 ? "" : "s"} move to No sub.` : ""}`)) return;
    if (await run(() => productsAPI.subs.remove(category, s.name))) say(`Sub "${s.name}" deleted`);
  };
  const assignOne = async (p, sub) => {
    if (await run(() => productsAPI.subs.assign([idOf(p)], sub))) say(`${p.name} → ${label(sub)}`);
  };
  const addPicked = async () => {
    const ids = candidates.filter((p) => picked.has(idOf(p))).map(idOf);
    if (!ids.length) { setNote({ ok: false, text: "Tick at least one product first" }); return; }
    const r = await run(() => productsAPI.subs.assign(ids, view));
    if (r) { setPicked(new Set()); say(`${r.updated ?? ids.length} product${ids.length === 1 ? "" : "s"} added to ${label(view)}`); }
  };
  const togglePick = (id) => setPicked((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allPicked = candidates.length > 0 && candidates.every((p) => picked.has(idOf(p)));
  const togglePickAll = () => setPicked(allPicked ? new Set() : new Set(candidates.map(idOf)));

  // "Black Tea 90ml" → sub "90ml": longest sub name wins
  const norm = (t) => String(t || "").toLowerCase().replace(/\s+/g, "");
  const matchPlan = useMemo(() => {
    const ordered = [...subs].sort((a, b) => norm(b.name).length - norm(a.name).length);
    const plan = new Map();
    for (const p of inCat) {
      const hit = ordered.find((s) => norm(s.name) && norm(p.name).includes(norm(s.name)));
      if (!hit || subOf(p).toLowerCase() === hit.name.toLowerCase()) continue;
      if (!plan.has(hit.name)) plan.set(hit.name, []);
      plan.get(hit.name).push(idOf(p));
    }
    return plan;
  }, [subs, inCat]); // eslint-disable-line react-hooks/exhaustive-deps
  const matchCount = [...matchPlan.values()].reduce((n, ids) => n + ids.length, 0);
  const matchByName = async () => {
    if (!matchCount) { setNote({ ok: true, text: "Every product whose name has a sub name is already in it" }); return; }
    const lines = [...matchPlan.entries()].map(([sub, ids]) => `${sub}: ${ids.length}`).join("\n");
    if (!confirm(`Move ${matchCount} product${matchCount === 1 ? "" : "s"} into the sub found in their name?\n\n${lines}`)) return;
    if (await run(async () => { for (const [sub, ids] of matchPlan.entries()) await productsAPI.subs.assign(ids, sub); })) say(`${matchCount} products moved by name`);
  };

  const chip = (active) => `h-9 px-2.5 text-sm font-semibold transition ${active ? "bg-coffee text-white" : "text-gray-800 hover:bg-gray-50"}`;
  const row = "flex items-center gap-2 px-2.5 py-1.5";

  return (
    <div className="mx-3 mb-3 p-3 rounded-xl bg-coffee/5 border-2 border-coffee/15 space-y-3">
      {(note || busy) && (
        <div className={`px-3 py-2 rounded-lg text-sm font-bold ${busy ? "bg-gray-100 text-gray-600" : note.ok ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"}`}>
          {busy ? "Saving…" : `${note.ok ? "✓" : "⚠"} ${note.text}`}
        </div>
      )}

      {/* Subs — click one to see and change its products */}
      <div>
        <p className="text-[12px] font-bold text-gray-500 uppercase mb-1.5">Subs in {category} — click one to see its products</p>
        <div className="flex flex-wrap gap-1.5">
          <span className="flex rounded-lg bg-white border-2 border-gray-200 overflow-hidden">
            <button onClick={() => setView(null)} className={chip(view === null)}>
              All <span className={`tnum ${view === null ? "text-white/70" : "text-gray-400"}`}>· {inCat.length}</span>
            </button>
          </span>
          {subs.map((s) => (
            <span key={s.name} className="flex items-center rounded-lg bg-white border-2 border-gray-200 overflow-hidden">
              {editing?.from === s.name ? (
                <input
                  autoFocus
                  value={editing.to}
                  onChange={(e) => setEditing({ ...editing, to: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); renameSub(); } if (e.key === "Escape") setEditing(null); }}
                  onBlur={renameSub}
                  className="h-9 px-2 w-40 text-sm font-semibold outline-none"
                />
              ) : (
                <button disabled={busy} onClick={() => setView(s.name)} className={chip(view === s.name)}>
                  {s.name} <span className={`tnum ${view === s.name ? "text-white/70" : "text-gray-400"}`}>· {s.count}</span>
                </button>
              )}
              {canManage && editing?.from !== s.name && (
                <>
                  <button disabled={busy} onClick={() => setEditing({ from: s.name, to: s.name })} title="Rename"
                    className="w-8 h-9 flex items-center justify-center text-gray-400 hover:text-coffee hover:bg-gray-50">
                    <HiPencil className="w-3.5 h-3.5" />
                  </button>
                  <button disabled={busy} onClick={() => deleteSub(s)} title="Delete"
                    className="w-8 h-9 flex items-center justify-center text-gray-300 hover:text-red-500 hover:bg-red-50">
                    <HiX className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </span>
          ))}
          {others > 0 && (
            <span className="flex rounded-lg bg-white border-2 border-dashed border-gray-300 overflow-hidden">
              <button onClick={() => setView("")} className={chip(view === "")}>
                No sub <span className={`tnum ${view === "" ? "text-white/70" : "text-gray-400"}`}>· {others}</span>
              </button>
            </span>
          )}
        </div>
        {canManage && (
          <div className="flex gap-2 mt-2">
            <input
              value={newSub}
              onChange={(e) => setNewSub(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addSub(); } }}
              placeholder={`New sub in ${category}, e.g. Coca-Cola`}
              className="flex-1 h-10 px-3 border-2 border-dashed border-gray-300 rounded-lg text-sm focus:border-coffee outline-none bg-white"
            />
            <button onClick={addSub} disabled={busy}
              className="h-10 px-3.5 rounded-lg bg-coffee text-white font-bold text-sm hover:bg-coffee-dark flex items-center gap-1 disabled:opacity-50">
              <HiPlus className="w-4 h-4" /> Add sub
            </button>
          </div>
        )}
      </div>

      {viewing ? (
        /* Every product in the category; the side tag shows the sub it is in (blank = not in any) */
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            {canManage && <input type="checkbox" checked={allPicked} onChange={togglePickAll} title="Tick all not in this sub" className="w-4 h-4 accent-coffee" />}
            <p className="text-[12px] font-bold text-gray-500 uppercase flex-1">
              {category}: {inCat.length} products · {members.length} in {label(view)} — tick the rest, then Add
            </p>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…"
              className="h-9 px-3 border-2 border-gray-200 rounded-lg text-sm focus:border-coffee outline-none bg-white w-40" />
            {canManage && (
              <button onClick={addPicked} disabled={busy || !picked.size}
                className="h-9 px-4 rounded-lg bg-coffee text-white font-extrabold text-sm disabled:opacity-40">
                Add{picked.size ? ` ${picked.size}` : ""} to {label(view)}
              </button>
            )}
          </div>
          <div className="max-h-[460px] overflow-y-auto rounded-lg border-2 border-gray-200 bg-white divide-y divide-gray-100">
            {inCat.filter(match).map((p) => {
              const id = idOf(p);
              const cur = subOf(p);
              const isIn = cur.toLowerCase() === view.toLowerCase();
              return (
                <div key={id} className={`${row} ${isIn ? "bg-green-50/60" : picked.has(id) ? "bg-coffee/10" : ""}`}>
                  {canManage && (isIn
                    ? <span className="w-4 h-4 flex-shrink-0 text-green-600 text-sm leading-4">✓</span>
                    : <input type="checkbox" checked={picked.has(id)} onChange={() => togglePick(id)} className="w-4 h-4 accent-coffee flex-shrink-0 cursor-pointer" />)}
                  <span onClick={() => canManage && !isIn && togglePick(id)}
                    className={`flex-1 min-w-0 text-sm font-semibold text-gray-800 truncate ${canManage && !isIn ? "cursor-pointer" : ""}`}>{p.name}</span>
                  <span className="text-[12px] text-gray-400 tnum flex-shrink-0">₹{p.price}</span>
                  <span className="w-24 flex-shrink-0 text-right">
                    {cur && (
                      <span className={`inline-block max-w-full truncate px-2 py-0.5 rounded-md text-[12px] font-bold ${isIn ? "bg-green-600 text-white" : "bg-gray-100 text-gray-600"}`}>
                        {cur}
                      </span>
                    )}
                  </span>
                  {canManage && view !== "" && (
                    <span className="w-[68px] flex-shrink-0 text-right">
                      {isIn && (
                        <button disabled={busy} onClick={() => assignOne(p, "")}
                          className="h-7 px-2 rounded-lg border-2 border-red-100 text-red-500 text-[11px] font-bold hover:bg-red-50">
                          Remove
                        </button>
                      )}
                    </span>
                  )}
                </div>
              );
            })}
            {inCat.filter(match).length === 0 && <p className="p-3 text-sm text-gray-400">No products{q ? " match" : ""}.</p>}
          </div>
        </div>
      ) : (
        /* All products with their sub */
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            <p className="text-[12px] font-bold text-gray-500 uppercase flex-1">
              All products in {category} ({inCat.length}) — choose the sub on the right
              {others > 0 && <span className="ml-2 normal-case text-amber-700">· {others} with no sub (yellow)</span>}
            </p>
            {canManage && subs.length > 0 && (
              <button onClick={matchByName} disabled={busy}
                className="h-9 px-3 rounded-lg border-2 border-coffee/40 bg-white text-coffee text-[12px] font-bold hover:bg-coffee/5 disabled:opacity-50"
                title="Puts each product in the sub whose name is in the product name">
                ✨ Match by name{matchCount ? ` (${matchCount})` : ""}
              </button>
            )}
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…"
              className="h-9 px-3 border-2 border-gray-200 rounded-lg text-sm focus:border-coffee outline-none bg-white w-40" />
          </div>
          <div className="max-h-[360px] overflow-y-auto rounded-lg border-2 border-gray-200 bg-white divide-y divide-gray-100">
            {allRows.map((p) => {
              const current = subOf(p);
              return (
                <div key={idOf(p)} className={`${row} ${current ? "" : "bg-amber-50"}`}>
                  <span className="flex-1 min-w-0 text-sm font-semibold text-gray-800 truncate">{p.name}</span>
                  <span className="text-[12px] text-gray-400 tnum flex-shrink-0">₹{p.price}</span>
                  <select
                    value={current}
                    disabled={!canManage || busy}
                    onChange={(e) => assignOne(p, e.target.value)}
                    className={`h-9 px-2 rounded-lg border-2 text-[13px] font-semibold flex-shrink-0 w-36 outline-none focus:border-coffee ${current ? "border-coffee/30 text-coffee-dark" : "border-gray-200 text-gray-400"}`}
                  >
                    <option value="">— No sub —</option>
                    {subs.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
                    {current && !subs.some((s) => s.name === current) && <option value={current}>{current}</option>}
                  </select>
                </div>
              );
            })}
            {allRows.length === 0 && <p className="p-3 text-sm text-gray-400">No products{q ? " match" : " in this category"}.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// BRANDS — plain names on the product, so this is a straight relabel
// ===========================================================================
function BrandsTab({ brands, products, canManage, onChanged, flash, setError }) {
  const [draft, setDraft] = useState(() => brands.map((name) => ({ key: name, name })));
  const [adding, setAdding] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(null); // { name, count, target }

  useEffect(() => { setDraft(brands.map((name) => ({ key: name, name }))); }, [brands]);

  const countFor = (name) => products.filter((p) => (p.brand || "") === name).length;
  const unbranded = products.filter((p) => !p.brand).length;

  const dirty = useMemo(
    () => draft.length !== brands.length || draft.some((d, i) => d.name !== brands[i]),
    [draft, brands]
  );

  const add = () => {
    const name = adding.trim();
    if (!name) return;
    if (draft.some((d) => d.name.toLowerCase() === name.toLowerCase())) { flash("That brand already exists", "err"); return; }
    setDraft((prev) => [...prev, { key: null, name }]);
    setAdding("");
  };

  const askRemove = (i) => {
    const d = draft[i];
    const count = d.key ? countFor(d.key) : 0;
    if (count === 0) { setDraft((prev) => prev.filter((_, j) => j !== i)); return; }
    setRemoving({ name: d.key, index: i, count, target: "" });
  };

  const save = async (reassign = {}) => {
    setSaving(true);
    try {
      const renames = {};
      for (const d of draft) if (d.key && d.key !== d.name) renames[d.key] = d.name;
      await productsAPI.updateBrands({
        brands: draft.map((d) => d.name.trim()).filter(Boolean),
        renames,
        reassign,
      });
      flash("Brands saved");
      setRemoving(null);
      await onChanged();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  };

  const confirmRemove = async () => {
    const next = draft.filter((_, j) => j !== removing.index);
    setDraft(next);
    const renames = {};
    for (const d of next) if (d.key && d.key !== d.name) renames[d.key] = d.name;
    setSaving(true);
    try {
      await productsAPI.updateBrands({
        brands: next.map((d) => d.name.trim()).filter(Boolean),
        renames,
        reassign: { [removing.name]: removing.target },
      });
      flash(removing.target ? `Moved to ${removing.target}` : "Brand cleared from those products");
      setRemoving(null);
      await onChanged();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  };

  return (
    <div className="space-y-3">
      <div className="bg-white rounded-xl border-2 border-gray-200 p-4">
        <h2 className="text-lg font-bold text-gray-900">Brands</h2>
        <p className="text-[13px] text-gray-500 mt-0.5">
          Used to filter the product list and to group your reports. Renaming a brand relabels every product
          that carries it. {unbranded > 0 && <span className="tnum">{unbranded} product{unbranded === 1 ? " has" : "s have"} no brand.</span>}
        </p>
      </div>

      <div className="bg-white rounded-xl border-2 border-gray-200 divide-y divide-gray-100">
        {draft.length === 0 && (
          <p className="p-6 text-center text-gray-400 text-sm">No brands yet. Add one below, or just type a brand when adding a product.</p>
        )}
        {draft.map((d, i) => (
          <div key={`${d.key ?? "new"}-${i}`} className="p-3 flex items-center gap-2">
            <input
              value={d.name}
              onChange={(e) => setDraft((prev) => prev.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
              disabled={!canManage}
              className="flex-1 min-w-0 h-11 px-3 border-2 border-gray-200 rounded-lg text-sm font-semibold focus:border-coffee focus:ring-2 focus:ring-coffee/20 outline-none disabled:bg-gray-50"
            />
            <span className="text-[12px] text-gray-400 tnum w-20 text-right flex-shrink-0 hidden sm:block">
              {d.key ? `${countFor(d.key)} item${countFor(d.key) === 1 ? "" : "s"}` : "new"}
            </span>
            {canManage && (
              <button onClick={() => askRemove(i)}
                className="w-10 h-10 flex items-center justify-center rounded-lg border-2 border-red-100 text-red-500 hover:bg-red-50 flex-shrink-0">
                <HiTrash className="w-4 h-4" />
              </button>
            )}
          </div>
        ))}

        {canManage && (
          <div className="p-3 flex gap-2">
            <input
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
              placeholder="New brand name"
              className="flex-1 h-11 px-3 border-2 border-dashed border-gray-300 rounded-lg text-sm focus:border-coffee outline-none"
            />
            <button onClick={add}
              className="h-11 px-4 rounded-lg bg-coffee text-white font-bold text-sm hover:bg-coffee-dark flex items-center gap-1.5">
              <HiPlus className="w-5 h-5" /> Add
            </button>
          </div>
        )}
      </div>

      {canManage && dirty && !removing && (
        <div className="sticky bottom-3 bg-coffee text-white rounded-xl p-3 flex items-center gap-3 shadow-lg">
          <p className="flex-1 text-sm font-semibold">Unsaved brand changes</p>
          <button onClick={() => setDraft(brands.map((name) => ({ key: name, name })))}
            className="h-11 px-4 rounded-lg bg-white/15 font-bold text-sm">Undo</button>
          <button onClick={() => save()} disabled={saving}
            className="h-11 px-5 rounded-lg bg-white text-coffee-dark font-extrabold text-sm disabled:opacity-50">
            {saving ? "Saving…" : "Save brands"}
          </button>
        </div>
      )}

      {removing && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4" onClick={() => setRemoving(null)}>
          <div className="bg-white rounded-2xl w-full max-w-[460px] p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-gray-900 mb-1">
              Remove &ldquo;{removing.name}&rdquo;?
            </h3>
            <p className="text-[13px] text-gray-500 mb-4 tnum">
              {removing.count} product{removing.count === 1 ? "" : "s"} carry this brand. Pick where they go — the products themselves are kept either way.
            </p>
            <select
              value={removing.target}
              onChange={(e) => setRemoving((r) => ({ ...r, target: e.target.value }))}
              className="w-full h-11 px-3 border-2 border-gray-200 rounded-lg text-sm font-semibold focus:border-coffee outline-none mb-5"
            >
              <option value="">Leave them with no brand</option>
              {draft.filter((d) => d.key !== removing.name).map((d) => (
                <option key={d.name} value={d.name}>Move to {d.name}</option>
              ))}
            </select>
            <div className="flex gap-2">
              <button onClick={() => setRemoving(null)}
                className="flex-1 h-12 rounded-xl border-2 border-gray-200 font-bold text-gray-700 hover:bg-gray-50">
                Keep brand
              </button>
              <button onClick={confirmRemove} disabled={saving}
                className="flex-1 h-12 rounded-xl bg-red-500 text-white font-extrabold hover:bg-red-600 disabled:opacity-50">
                Remove brand
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// STOCK — move stock in and out, and see what needs reordering
// ===========================================================================
const MOVEMENT_TYPES = [
  { id: "purchase",   label: "Stock in",   sign: +1, hint: "Delivery received" },
  { id: "return",     label: "Return in",  sign: +1, hint: "Customer returned it" },
  { id: "wastage",    label: "Wastage",    sign: -1, hint: "Spoiled, broken or expired" },
  { id: "adjustment", label: "Correction", sign: 0,  hint: "Count differs from the system" },
];

function StockTab({ products, categories, shopLimit, canManage, onChanged, flash, setError }) {
  const [mode, setMode] = useState("alerts");    // alerts | move | count
  const [search, setSearch] = useState("");
  const [movement, setMovement] = useState("purchase");
  const [reason, setReason] = useState("");
  const [rows, setRows] = useState({});          // productId -> entered number
  const [saving, setSaving] = useState(false);

  const tracked = useMemo(() => products.filter((p) => p.trackStock), [products]);
  const catName = (t) => categories[Number(t) - 1] || "";

  const lowList = useMemo(() => {
    return tracked
      .filter((p) => (p.stock || 0) <= alertLevel(p, shopLimit))
      .sort((a, b) => (a.stock || 0) - (b.stock || 0));
  }, [tracked, shopLimit]);

  const pickable = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base = mode === "count" ? tracked : products;
    if (!q) return base.slice(0, 50);
    return base
      .filter((p) => `${p.name} ${p.sku || ""} ${p.barcode || ""} ${p.brand || ""}`.toLowerCase().includes(q))
      .slice(0, 50);
  }, [products, tracked, search, mode]);

  const def = MOVEMENT_TYPES.find((m) => m.id === movement) || MOVEMENT_TYPES[0];
  const entered = Object.entries(rows).filter(([, v]) => v !== "" && Number(v) !== 0);

  const submit = async () => {
    if (entered.length === 0) { flash("Enter a quantity on at least one product", "err"); return; }
    setSaving(true);
    try {
      const entries = entered.map(([productId, value]) => {
        const p = products.find((x) => x.id === productId);
        const n = Number(value);
        if (mode === "count") {
          // A stock take gives the counted total; send the difference
          return { productId, quantity: n - (Number(p?.stock) || 0) };
        }
        return { productId, quantity: def.sign === 0 ? n : Math.abs(n) * def.sign };
      }).filter((e) => e.quantity !== 0);

      if (entries.length === 0) { flash("Those counts already match the system", "err"); setSaving(false); return; }

      await stockAPI.bulkAdjust({
        type: mode === "count" ? "adjustment" : movement,
        reason: reason || (mode === "count" ? "Stock take" : def.hint),
        entries,
      });
      flash(`${entries.length} product${entries.length === 1 ? "" : "s"} updated`);
      setRows({}); setReason(""); setSearch("");
      await onChanged();
    } catch (err) {
      // The server validates the whole batch first, so a refusal means nothing
      // was applied — surface exactly which rows are wrong.
      const problems = err.data?.problems;
      setError(problems?.length
        ? `Nothing was applied. ${problems.map((p) => `${p.name || p.productId}: ${p.error}`).join(" · ")}`
        : err.message);
    } finally { setSaving(false); }
  };

  return (
    <div className="space-y-3">
      {/* Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard label="Tracked products" value={tracked.length} />
        <StatCard label="Low stock" value={lowList.filter((p) => (p.stock || 0) > 0).length} tone="orange" />
        <StatCard label="Out of stock" value={tracked.filter((p) => (p.stock || 0) <= 0).length} tone="red" />
        <StatCard
          label="Stock value (at cost)"
          value={`₹${tracked.reduce((s, p) => s + (p.stock || 0) * (p.purchaseRate || 0), 0).toFixed(0)}`}
        />
      </div>

      {/* Mode switch */}
      <div className="bg-white rounded-xl border-2 border-gray-200 p-3">
        <div className="flex flex-wrap gap-2">
          {[
            { id: "alerts", label: "Needs reordering" },
            { id: "move",   label: "Stock in / out" },
            { id: "count",  label: "Stock take" },
          ].map((m) => (
            <button key={m.id} onClick={() => { setMode(m.id); setRows({}); }}
              className={`h-11 px-4 rounded-lg text-sm font-bold transition ${
                mode === m.id ? "bg-coffee text-white" : "border-2 border-gray-200 text-gray-600 hover:border-coffee"
              }`}>
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* ---- Low-stock list ---- */}
      {mode === "alerts" && (
        <div className="bg-white rounded-xl border-2 border-gray-200 overflow-hidden">
          {lowList.length === 0 ? (
            <div className="p-10 text-center">
              <HiCheckCircle className="w-10 h-10 text-green-500 mx-auto mb-2" />
              <p className="font-bold text-gray-700">Nothing needs reordering</p>
              <p className="text-[13px] text-gray-400 mt-1">
                {tracked.length === 0
                  ? "No product has stock tracking turned on yet. Turn it on when editing a product."
                  : "Every tracked product is above its alert level."}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100">
              {lowList.map((p) => {
                const st = stockState(p, shopLimit);
                return (
                  <div key={p.id} className="p-3 flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-[15px] text-gray-900 break-words">{p.name}</p>
                      <p className="text-[12px] text-gray-400">
                        {catName(p.type)}{p.brand ? ` · ${p.brand}` : ""} · alert at {alertLevel(p, shopLimit)} {p.unit || "pcs"}
                      </p>
                    </div>
                    <span className={`px-2.5 py-1 rounded-lg text-[12px] font-bold ${st.tone} tnum flex-shrink-0`}>
                      {p.stock || 0} {p.unit || "pcs"}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ---- Stock in/out and stock take ---- */}
      {(mode === "move" || mode === "count") && (
        <>
          <div className="bg-white rounded-xl border-2 border-gray-200 p-3 space-y-3">
            {mode === "move" && (
              <div>
                <label className="block text-[12px] font-bold text-gray-500 mb-1.5">Movement type</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {MOVEMENT_TYPES.map((m) => (
                    <button key={m.id} onClick={() => setMovement(m.id)}
                      className={`h-auto py-2.5 px-3 rounded-lg border-2 text-left transition ${
                        movement === m.id ? "border-coffee bg-coffee/10" : "border-gray-200 hover:border-coffee/40"
                      }`}>
                      <span className="block text-[13px] font-bold text-gray-800">{m.label}</span>
                      <span className="block text-[11px] text-gray-500">{m.hint}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {mode === "count" && (
              <p className="text-[13px] text-gray-600 bg-amber-50 border-2 border-amber-200 rounded-lg p-3">
                Enter what you actually counted on the shelf. The difference against the system is recorded as a correction.
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <HiSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 pointer-events-none" />
                <input value={search} onChange={(e) => setSearch(e.target.value)}
                  placeholder="Find a product…"
                  className="w-full h-11 pl-10 pr-3 border-2 border-gray-200 rounded-lg text-sm focus:border-coffee outline-none" />
              </div>
              <input value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder={mode === "count" ? "Note (optional)" : "Reason / invoice no. (optional)"}
                className="flex-1 min-w-[200px] h-11 px-3 border-2 border-gray-200 rounded-lg text-sm focus:border-coffee outline-none" />
            </div>
          </div>

          <div className="bg-white rounded-xl border-2 border-gray-200 overflow-hidden">
            {pickable.length === 0 ? (
              <p className="p-8 text-center text-gray-400 text-sm">
                {mode === "count" && tracked.length === 0
                  ? "No stock-tracked products yet."
                  : "No product matches that search."}
              </p>
            ) : (
              <div className="divide-y divide-gray-100">
                {pickable.map((p) => {
                  const val = rows[p.id] ?? "";
                  const current = Number(p.stock) || 0;
                  const diff = mode === "count" && val !== "" ? Number(val) - current : null;
                  return (
                    <div key={p.id} className="p-3 flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="font-bold text-[14px] text-gray-900 break-words">{p.name}</p>
                        <p className="text-[12px] text-gray-400 tnum">
                          {catName(p.type)}{p.brand ? ` · ${p.brand}` : ""} · now {current} {p.unit || "pcs"}
                          {!p.trackStock && " · tracking will turn on"}
                        </p>
                      </div>
                      {diff !== null && diff !== 0 && (
                        <span className={`text-[12px] font-bold tnum flex-shrink-0 ${diff > 0 ? "text-green-600" : "text-red-600"}`}>
                          {diff > 0 ? "+" : ""}{diff}
                        </span>
                      )}
                      <input
                        type="number"
                        inputMode="numeric"
                        value={val}
                        disabled={!canManage}
                        onChange={(e) => setRows((r) => ({ ...r, [p.id]: e.target.value }))}
                        placeholder={mode === "count" ? String(current) : def.sign === 0 ? "+/-" : "0"}
                        className="w-24 h-11 px-2 text-center border-2 border-gray-200 rounded-lg text-[15px] font-bold tnum focus:border-coffee focus:ring-2 focus:ring-coffee/20 outline-none disabled:bg-gray-50 flex-shrink-0"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {canManage && entered.length > 0 && (
            <div className="sticky bottom-3 bg-coffee text-white rounded-xl p-3 flex items-center gap-3 shadow-lg">
              <p className="flex-1 text-sm font-semibold tnum">
                {entered.length} product{entered.length === 1 ? "" : "s"} ·{" "}
                {mode === "count" ? "stock take" : def.label.toLowerCase()}
              </p>
              <button onClick={() => setRows({})} className="h-11 px-4 rounded-lg bg-white/15 font-bold text-sm">Clear</button>
              <button onClick={submit} disabled={saving}
                className="h-11 px-5 rounded-lg bg-white text-coffee-dark font-extrabold text-sm disabled:opacity-50">
                {saving ? "Saving…" : "Apply"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function StatCard({ label, value, tone }) {
  const tones = {
    orange: "text-orange-600",
    red: "text-red-600",
  };
  return (
    <div className="bg-white rounded-xl border-2 border-gray-200 p-3">
      <p className="text-[12px] font-bold text-gray-400 uppercase tracking-wide">{label}</p>
      <p className={`text-2xl font-extrabold tnum mt-0.5 ${tones[tone] || "text-coffee-dark"}`}>{value}</p>
    </div>
  );
}
function NewPurchase({
  form,
  setForm,
  searchProduct,
  setSearchProduct,
  suggestions,
  onSelectProduct,
  onRemoveItem,
  onSave,
  loading,
}) {
  const grandTotal = form.items.reduce((sum, i) => sum + i.qty * i.costPrice, 0);

  return (
    <div className="bg-white rounded-lg shadow p-4 sm:p-6 max-w-2xl mx-auto">
      <h2 className="text-lg font-bold text-coffee-dark mb-4">New Purchase</h2>

      <div className="space-y-4 mb-6">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Supplier Name</label>
          <input
            type="text"
            value={form.supplier}
            onChange={(e) => setForm({ ...form, supplier: e.target.value })}
            placeholder="Enter supplier name"
            className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-accent focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Phone</label>
            <input
              type="tel"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="Phone number"
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-accent focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Invoice #</label>
            <input
              type="text"
              value={form.invoiceNumber}
              onChange={(e) => setForm({ ...form, invoiceNumber: e.target.value })}
              placeholder="Invoice number"
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-accent focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Date</label>
          <input
            type="date"
            value={form.date}
            onChange={(e) => setForm({ ...form, date: e.target.value })}
            className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-accent focus:outline-none"
          />
        </div>

        {/* Product Search */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Add Items</label>
          <div className="relative">
            <input
              type="text"
              value={searchProduct}
              onChange={(e) => setSearchProduct(e.target.value)}
              placeholder="Search products..."
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-accent focus:outline-none"
            />
            {suggestions.length > 0 && (
              <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg z-10">
                {suggestions.map((prod) => (
                  <button
                    key={prod.id}
                    onClick={() => onSelectProduct(prod)}
                    className="w-full text-left px-3 py-2 hover:bg-gray-50 text-sm border-b last:border-b-0"
                  >
                    {prod.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Items List */}
        {form.items.length > 0 && (
          <div className="border border-gray-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200">
                    <th className="text-left px-3 py-2 font-semibold text-gray-700">Product</th>
                    <th className="text-center px-3 py-2 font-semibold text-gray-700">Qty</th>
                    <th className="text-right px-3 py-2 font-semibold text-gray-700">Cost Price</th>
                    <th className="text-right px-3 py-2 font-semibold text-gray-700">Total</th>
                    <th className="text-center px-3 py-2 font-semibold text-gray-700">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {form.items.map((item, idx) => (
                    <tr key={idx} className="border-b border-gray-100 hover:bg-gray-50">
                      <td className="px-3 py-2 text-gray-700">{item.product}</td>
                      <td className="px-3 py-2 text-center">
                        <input
                          type="number"
                          min="1"
                          value={item.qty}
                          onChange={(e) => {
                            const newItems = [...form.items];
                            newItems[idx].qty = parseInt(e.target.value) || 1;
                            setForm({ ...form, items: newItems });
                          }}
                          className="w-12 px-1 py-1 border border-gray-200 rounded text-center text-sm"
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={item.costPrice}
                          onChange={(e) => {
                            const newItems = [...form.items];
                            newItems[idx].costPrice = parseFloat(e.target.value) || 0;
                            setForm({ ...form, items: newItems });
                          }}
                          className="w-20 px-1 py-1 border border-gray-200 rounded text-right text-sm"
                        />
                      </td>
                      <td className="px-3 py-2 text-right font-semibold text-coffee-dark">
                        ₹{(item.qty * item.costPrice).toFixed(2)}
                      </td>
                      <td className="px-3 py-2 text-center">
                        <button
                          onClick={() => onRemoveItem(item.productId)}
                          className="text-red-600 hover:text-red-800 transition-colors"
                        >
                          <HiX className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-gray-50 px-3 py-3 border-t border-gray-200 flex justify-between items-center">
              <span className="font-semibold text-gray-700">Grand Total</span>
              <span className="text-lg font-bold text-coffee-dark">₹{grandTotal.toFixed(2)}</span>
            </div>
          </div>
        )}
      </div>

      <button
        onClick={onSave}
        disabled={loading || form.items.length === 0 || !form.supplier.trim()}
        className="w-full px-4 py-2.5 bg-green-600 text-white font-semibold rounded-lg hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {loading ? "Saving..." : "Save Purchase"}
      </button>
    </div>
  );
}

// ===== PURCHASE HISTORY =====
function PurchaseHistory({ purchases, loading, expandedPurchase, setExpandedPurchase }) {
  return (
    <div className="bg-white rounded-lg shadow">
      {loading ? (
        <div className="flex items-center justify-center py-12">
          <div className="text-center">
            <div className="w-8 h-8 border-4 border-coffee border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-coffee-light text-sm">Loading purchases...</p>
          </div>
        </div>
      ) : purchases.length === 0 ? (
        <div className="text-center py-12 text-coffee-light">
          <p className="text-sm">No purchases found</p>
        </div>
      ) : (
        <div className="divide-y divide-gray-200">
          {purchases.map((purchase) => (
            <div key={purchase._id || purchase.id} className="p-4">
              <button
                onClick={() =>
                  setExpandedPurchase(expandedPurchase === purchase._id ? null : purchase._id)
                }
                className="w-full text-left flex items-center justify-between hover:bg-gray-50 p-2 -m-2 rounded transition-colors"
              >
                <div>
                  <p className="font-semibold text-coffee-dark">{purchase.supplier}</p>
                  <p className="text-xs text-gray-500 mt-1">
                    {purchase.invoiceNumber} • {new Date(purchase.date || purchase.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <p className="font-bold text-coffee-dark">₹{(purchase.total || 0).toFixed(2)}</p>
                    <p className="text-xs text-gray-500">{purchase.items?.length || 0} items</p>
                  </div>
                  <HiChevronDown
                    className={`w-5 h-5 text-gray-400 transition-transform ${
                      expandedPurchase === purchase._id ? "rotate-180" : ""
                    }`}
                  />
                </div>
              </button>

              {expandedPurchase === purchase._id && purchase.items && (
                <div className="mt-3 pt-3 border-t border-gray-100">
                  <div className="space-y-2">
                    {purchase.items.map((item, idx) => (
                      <div key={idx} className="flex justify-between text-sm">
                        <span className="text-gray-700">{item.product || item.name}</span>
                        <span className="text-gray-500">
                          {item.quantity} × ₹{(item.costPrice || 0).toFixed(2)} = ₹
                          {(item.quantity * (item.costPrice || 0)).toFixed(2)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ===== STOCK LOG =====
function StockLog({ log, loading, logTypeFilter, setLogTypeFilter }) {
  const filteredLog =
    logTypeFilter === "all"
      ? log
      : log.filter((entry) => entry.type === logTypeFilter);

  return (
    <div className="space-y-4">
      {/* Filter */}
      <div className="bg-white rounded-lg shadow p-4 flex gap-2 flex-wrap">
        {["all", "received", "wastage", "adjustment"].map((type) => (
          <button
            key={type}
            onClick={() => setLogTypeFilter(type)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all ${
              logTypeFilter === type
                ? "bg-accent text-coffee-dark"
                : "bg-gray-200 text-gray-700 hover:bg-gray-300"
            }`}
          >
            {type.charAt(0).toUpperCase() + type.slice(1)}
          </button>
        ))}
      </div>

      {/* Table */}
      <div className="bg-white rounded-lg shadow overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="text-center">
              <div className="w-8 h-8 border-4 border-coffee border-t-transparent rounded-full animate-spin mx-auto mb-3" />
              <p className="text-coffee-light text-sm">Loading log...</p>
            </div>
          </div>
        ) : filteredLog.length === 0 ? (
          <div className="text-center py-12 text-coffee-light">
            <p className="text-sm">No entries found</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="text-left px-4 py-2 font-semibold text-gray-700">Date</th>
                  <th className="text-left px-4 py-2 font-semibold text-gray-700">Product</th>
                  <th className="text-center px-4 py-2 font-semibold text-gray-700">Type</th>
                  <th className="text-center px-4 py-2 font-semibold text-gray-700">Qty</th>
                  <th className="text-center px-4 py-2 font-semibold text-gray-700">Prev</th>
                  <th className="text-center px-4 py-2 font-semibold text-gray-700">New</th>
                  <th className="text-left px-4 py-2 font-semibold text-gray-700">Reason</th>
                </tr>
              </thead>
              <tbody>
                {filteredLog.map((entry, idx) => (
                  <tr key={idx} className="border-b border-gray-100 hover:bg-gray-50">
                    <td className="px-4 py-2 text-gray-700">
                      {new Date(entry.date || entry.createdAt).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-2 text-coffee-dark font-medium">{entry.product || entry.productName}</td>
                    <td className="px-4 py-2 text-center">
                      <span className="px-2 py-1 rounded text-xs font-medium bg-accent/30 text-coffee-dark">
                        {entry.type}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-center text-gray-700">{entry.quantity}</td>
                    <td className="px-4 py-2 text-center text-gray-600">{entry.previousStock || 0}</td>
                    <td className="px-4 py-2 text-center font-semibold text-coffee-dark">{entry.newStock || 0}</td>
                    <td className="px-4 py-2 text-gray-500">{entry.reason || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
