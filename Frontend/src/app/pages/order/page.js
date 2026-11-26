"use client";
import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import {
  Bars4Icon,
} from "@heroicons/react/24/solid";
import {
  HiShoppingCart,
  HiX,
  HiPrinter,
  HiCheckCircle,
  HiExclamationCircle,
  HiShare,
  HiSearch,
  HiClock,
  HiUser,
  HiCash,
  HiCreditCard,
  HiDeviceMobile,
  HiMinus,
  HiPlus,
  HiTrash,
  HiPencil,
  HiViewGrid,
  HiViewList,
  HiStar,
} from "react-icons/hi";
import Sidebar from "../../components/Sidebar";
import {
  authAPI,
  productsAPI,
  ordersAPI,
  tablesAPI,
  shiftsAPI,
  customersAPI,
  settingsAPI,
  expensesAPI,
  reportsAPI,
  imageSrc,
  heldBillsAPI,
} from "@/app/lib/api";
import ImageUpload from "@/app/components/ImageUpload";
import { queueOrder, getPendingCount, syncOrders, cacheData, getCachedData } from "@/app/lib/offlineQueue";
import { getISTToday } from "@/app/lib/dateUtils";
import { calculateSalesSummary, calculateExpenseSummary, aggregatePaymentMethods } from "@/app/lib/calculations";
import { clearAuth, offlineAuthCheck } from "@/app/lib/authUtils";
const cleanUrl = (u) => (u ? u.replace(/[\r\n]+/g, "").trim().replace(/%20/g, " ") : "");
// Product.type (1-N) → category name — default fallback, overridden by settings.productCategories
const DEFAULT_PRODUCT_CATS = ["Tea","Coffee","Dairy Products","Snacks","Evening Special","Fresh Juice","Cool Drinks","Ice Cream","Karupatti Ice Cream","Karupatti Snacks","Other Snacks","Biscuits & Cakes","Parcel"];
const DEFAULT_EXPENSE_CATS = ["Milk","Curd","Grocery & Vegetables","Essential Items","Samosa","Puffs","Water","Wastage","Other","Salary","Rent","EB","Gas"];
function buildCategoryMap(arr) { const m = {}; arr.forEach((c, i) => { m[i + 1] = c; }); return m; }
let categoryMap = buildCategoryMap(DEFAULT_PRODUCT_CATS);
let menusType = [...DEFAULT_PRODUCT_CATS];

// ===================================================================
// SEARCH — token + fuzzy subsequence matching, ranked.
// Fixes: "capu" must find "Cappuccino"; "cold brew" must find "Brew, Cold".
// ===================================================================
const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();

/** true if `q` appears in `text` as an in-order subsequence (typo/abbrev tolerant) */
function isSubsequence(q, text) {
  let i = 0;
  for (let j = 0; j < text.length && i < q.length; j++) {
    if (text[j] === q[i]) i++;
  }
  return i === q.length;
}

/** Score a product against query tokens. -1 = no match. Higher = better. */
function scoreProduct(product, tokens, catName, salesRank) {
  const name = norm(product.name);
  const hay = name + " " + norm(catName) + " " + norm(product.brand) + " " + norm(product.code) + " " + norm(product.sku) + " " + norm(product.barcode);
  let score = 0;
  for (const t of tokens) {
    if (name.startsWith(t)) score += 40;
    else if (name.includes(" " + t)) score += 28;          // word-start inside name
    else if (name.includes(t)) score += 16;
    else if (hay.includes(t)) score += 8;                   // matched category / code
    else if (isSubsequence(t, name)) score += 4;            // fuzzy: "capu" → "cappuccino"
    else return -1;                                          // every token must match somehow
  }
  // shorter names rank higher for equal matches; popular items float up
  score += Math.max(0, 12 - name.length / 4);
  score += (salesRank || 0);
  return score;
}

export default function OrderPage() {
  const router = useRouter();
  const searchRef = useRef(null);
  const gridScrollRef = useRef(null);

  // Auth & Loading
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  // Products
  const [products, setProducts] = useState([]);
  // Dynamic categories from settings
  const [productCats, setProductCats] = useState(DEFAULT_PRODUCT_CATS);
  const [expenseCats, setExpenseCats] = useState(DEFAULT_EXPENSE_CATS);

  // UI State
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  // currentCategory: null = "All items", -1 = Quick/favourites, 0..n = category index
  const [currentCategory, setCurrentCategory] = useState(null);
  // Brand chosen inside the open category ("" = all brands, "__none__" = items without a brand)
  const [currentBrand, setCurrentBrand] = useState("");
  useEffect(() => { setCurrentBrand(""); }, [currentCategory]);
  const [viewMode, setViewMode] = useState("grid");   // grid | list
  const [fontScale, setFontScale] = useState(1);      // 1 | 1.15 | 1.3
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [mobilePane, setMobilePane] = useState("items"); // items | cart (small screens)

  // Restore device-local view preferences
  useEffect(() => {
    try {
      const v = localStorage.getItem("pos_viewMode"); if (v) setViewMode(v);
      const f = parseFloat(localStorage.getItem("pos_fontScale") || "1"); if (f) setFontScale(f);
    } catch {}
  }, []);
  useEffect(() => { try { localStorage.setItem("pos_viewMode", viewMode); localStorage.setItem("pos_fontScale", String(fontScale)); } catch {} }, [viewMode, fontScale]);

  // Multi-bill tabs — held bills array + active bill index
  const [heldBills, setHeldBills] = useState(() => {
    if (typeof window === "undefined") return [];
    try { const saved = localStorage.getItem("pos_heldBills"); return saved ? JSON.parse(saved) : []; } catch { return []; }
  });
  const [activeBillTab, setActiveBillTab] = useState(0); // 0 = current bill, 1+ = held bill index+1

  // Bill State — restore from localStorage on mount
  const [billItems, setBillItems] = useState(() => {
    if (typeof window === "undefined") return [];
    try { const saved = localStorage.getItem("pos_bill"); return saved ? JSON.parse(saved) : []; } catch { return []; }
  });
  const [selectedBillIndex, setSelectedBillIndex] = useState(-1);
  const [billFocused, setBillFocused] = useState(false);
  const [tableNo, setTableNo] = useState(() => {
    if (typeof window === "undefined") return "";
    return localStorage.getItem("pos_table") || "";
  });
  // Order type picker removed (shop bills everything the same way) — kept fixed for the order record
  const [orderType, setOrderType] = useState("dine-in");
  const [customer, setCustomer] = useState(null);
  const [discountAmount, setDiscountAmount] = useState(() => {
    if (typeof window === "undefined") return 0;
    return Number(localStorage.getItem("pos_discount") || 0);
  });
  const [discountCode, setDiscountCode] = useState("");

  // Recently sold items on this terminal (1-tap repeat during a rush)
  const [recentIds, setRecentIds] = useState(() => {
    if (typeof window === "undefined") return [];
    try { return JSON.parse(localStorage.getItem("pos_recent") || "[]"); } catch { return []; }
  });
  // Manually pinned favourites
  const [pinnedIds, setPinnedIds] = useState(() => {
    if (typeof window === "undefined") return [];
    try { return JSON.parse(localStorage.getItem("pos_pinned") || "[]"); } catch { return []; }
  });
  useEffect(() => { try { localStorage.setItem("pos_recent", JSON.stringify(recentIds)); localStorage.setItem("pos_pinned", JSON.stringify(pinnedIds)); } catch {} }, [recentIds, pinnedIds]);

  // Undo stack — replaces confirm dialogs for reversible cart actions
  const [undoToast, setUndoToast] = useState(null); // { message, snapshot, ts }
  const undoTimerRef = useRef(null);
  const pushUndo = useCallback((message, snapshot) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoToast({ message, snapshot, ts: Date.now() });
    undoTimerRef.current = setTimeout(() => setUndoToast(null), 6000);
  }, []);
  const doUndo = useCallback(() => {
    setUndoToast((t) => {
      if (t?.snapshot) setBillItems(t.snapshot);
      return null;
    });
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);

  // Line editor (qty / notes / line discount) — opened deliberately, not on every tap
  const [lineEditor, setLineEditor] = useState(null); // { index }

  // Short-lived warning (out of stock, etc.)
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(t);
  }, [notice]);

  // addProduct is memoised, so it reads the current bill through a ref
  const billItemsRef = useRef([]);

  // ===== Held bills live in MongoDB (shared by every counter); this browser keeps a copy for offline =====
  const heldBillsRef = useRef(heldBills);
  useEffect(() => { heldBillsRef.current = heldBills; }, [heldBills]);
  const removingHeld = useRef(new Set()); // deletes in flight — don't let a refresh bring them back
  const newHeldId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  /** Save one held bill to the server; marks it synced when it lands. */
  const pushHeld = useCallback((held) => {
    heldBillsAPI.save(held)
      .then(() => setHeldBills((prev) => prev.map((h) => (h.id === held.id ? { ...h, synced: true } : h))))
      .catch(() => {}); // offline — syncHeldBills retries
  }, []);

  /** Remove a held bill on the server (resumed or discarded). */
  const dropHeld = useCallback((id) => {
    removingHeld.current.add(String(id));
    return heldBillsAPI.remove(id)
      .then(() => "ok")
      .catch((err) => {
        if (err?.status === 404) return "gone";
        try {
          const q = JSON.parse(localStorage.getItem("pos_heldDeletes") || "[]");
          localStorage.setItem("pos_heldDeletes", JSON.stringify([...new Set([...q, String(id)])]));
        } catch {}
        return "queued";
      })
      .finally(() => removingHeld.current.delete(String(id)));
  }, []);

  /** Bring this counter in step with MongoDB: replay offline work, then take the server list. */
  const syncHeldBills = useCallback(async () => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    try {
      let pending = [];
      try { pending = JSON.parse(localStorage.getItem("pos_heldDeletes") || "[]"); } catch {}
      const left = [];
      for (const id of pending) {
        try { await heldBillsAPI.remove(id); } catch (err) { if (err?.status !== 404) left.push(id); }
      }
      try { localStorage.setItem("pos_heldDeletes", JSON.stringify(left)); } catch {}

      for (const h of heldBillsRef.current.filter((x) => !x.synced)) {
        try { await heldBillsAPI.save(h); } catch {}
      }

      const server = await heldBillsAPI.list();
      const serverIds = new Set(server.map((b) => String(b.id)));
      const fromServer = server.filter((b) => !removingHeld.current.has(String(b.id)) && !left.includes(String(b.id)));
      const localOnly = heldBillsRef.current.filter((h) => !h.synced && !serverIds.has(String(h.id)));
      setHeldBills([...fromServer, ...localOnly]);
    } catch {}
  }, []);

  // Hold current bill and start new one
  const holdCurrentBill = () => {
    if (billItems.length === 0) return;
    const held = { id: newHeldId(), items: [...billItems], tableNo, orderType, customer, discountAmount, discountCode, createdAt: new Date().toISOString(), synced: false };
    setHeldBills((prev) => [...prev, held]);
    pushHeld(held);
    // Clear current bill for new order
    setBillItems([]);
    setTableNo("");
    setOrderType("dine-in");
    setCustomer(null);
    setDiscountAmount(0);
    setDiscountCode("");
    setActiveBillTab(0);
    refocusSearch();
  };

  // Resume a held bill (swap with current)
  const resumeHeldBill = (heldIndex) => {
    const held = heldBills[heldIndex];
    if (!held) return;
    // If current bill has items, hold it first
    if (billItems.length > 0) {
      const currentHeld = { id: newHeldId(), items: [...billItems], tableNo, orderType, customer, discountAmount, discountCode, createdAt: new Date().toISOString(), synced: false };
      setHeldBills((prev) => {
        const updated = [...prev];
        updated.splice(heldIndex, 1); // Remove the one being resumed
        return [...updated, currentHeld]; // Add current as held
      });
      pushHeld(currentHeld);
    } else {
      setHeldBills((prev) => prev.filter((_, i) => i !== heldIndex));
    }
    dropHeld(held.id).then((r) => {
      if (r === "gone" && held.synced) setNotice("This held bill was already opened on another counter — check before billing it again");
    });
    // Load held bill into current
    setBillItems(held.items || []);
    setTableNo(held.tableNo || "");
    setOrderType("dine-in");
    setCustomer(held.customer || null);
    setDiscountAmount(held.discountAmount || 0);
    setDiscountCode(held.discountCode || "");
    setActiveBillTab(0);
    refocusSearch();
  };

  // Delete a held bill
  const deleteHeldBill = (heldIndex) => {
    const held = heldBills[heldIndex];
    setHeldBills((prev) => prev.filter((_, i) => i !== heldIndex));
    if (held) dropHeld(held.id);
  };

  // Persist bill to localStorage on every change
  useEffect(() => {
    billItemsRef.current = billItems;
    try {
      localStorage.setItem("pos_bill", JSON.stringify(billItems));
      localStorage.setItem("pos_table", tableNo);
      localStorage.setItem("pos_orderType", orderType);
      localStorage.setItem("pos_discount", String(discountAmount));
      localStorage.setItem("pos_heldBills", JSON.stringify(heldBills));
    } catch {}
  }, [billItems, tableNo, orderType, discountAmount, heldBills]);

  // Popups
  const [activePopup, setActivePopup] = useState(null);
  const [confirmClear, setConfirmClear] = useState(false);

  // Payment
  const [radioChecked, setRadioChecked] = useState("cash");
  const [cashReceived, setCashReceived] = useState("");

  // Order Save State
  const [saving, setSaving] = useState(false);
  const [orderSaved, setOrderSaved] = useState(false);
  const [orderError, setOrderError] = useState(null);
  const [receiptData, setReceiptData] = useState(null);
  const [lastOrderId, setLastOrderId] = useState(null);
  // Double-submit guard that lives OUTSIDE React state — a re-render cannot reset it
  const inFlightRef = useRef(false);
  const idempotencyRef = useRef(null);

  // Shop settings (tax config, etc.)
  const [shopSettings, setShopSettings] = useState({
    taxEnabled: false, cgstRate: 2.5, sgstRate: 2.5, inclusiveTax: true,
    shopName: "NELLAI KARUPATTI COFFEE", shopTagline: "", shopAddress: "", shopCity: "",
    shopPhone: "", gstNumber: "", fssaiNumber: "", receiptFooter: "Thank You! Visit Again",
    roundOff: true,
  });

  // Tables & Shifts
  const [tables, setTables] = useState([]);
  const [shift, setShift] = useState(null);
  const [cashier, setCashier] = useState("Cashier");
  const [userRole, setUserRole] = useState("cashier");

  // Online/Offline state
  const [isOnline, setIsOnline] = useState(true);
  const [offlineCount, setOfflineCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  // Auth check (offline-safe — uses cached token when offline)
  useEffect(() => {
    const checkAuth = async () => {
      const user = await offlineAuthCheck(authAPI, router);
      if (user) {
        setIsAuthenticated(true);
        setCashier(user.username || localStorage.getItem("userName") || "Cashier");
        setUserRole(user.role || localStorage.getItem("userRole") || "cashier");
      }
      setIsLoading(false);
    };
    checkAuth();
  }, [router]);

  // Held bills: load from MongoDB, refresh every 15 s (other counters), and on reconnect
  useEffect(() => {
    if (!isAuthenticated) return;
    syncHeldBills();
    const t = setInterval(syncHeldBills, 15000);
    window.addEventListener("online", syncHeldBills);
    return () => { clearInterval(t); window.removeEventListener("online", syncHeldBills); };
  }, [isAuthenticated, syncHeldBills]);

  // Load products (online → fetch + cache, offline → use cached data)
  useEffect(() => {
    if (!isAuthenticated) return;
    const loadData = async () => {
      try {
        const prods = await productsAPI.getAll({ available: true });
        const mapped = prods.map((p) => ({ ...p, imageUrl: cleanUrl(p.imageUrl) }));
        setProducts(mapped);
        // Cache for offline use
        cacheData("products", mapped);

        const tbls = await tablesAPI.getAll();
        setTables(tbls || []);
        cacheData("tables", tbls || []);

        const sh = await shiftsAPI.current();
        setShift(sh);

        try {
          const s = await settingsAPI.get();
          if (s) {
            setShopSettings(s); cacheData("settings", s);
            if (s.productCategories?.length) { setProductCats(s.productCategories); categoryMap = buildCategoryMap(s.productCategories); menusType = [...s.productCategories]; }
            if (s.expenseCategories?.length) setExpenseCats(s.expenseCategories);
          }
        } catch {}
      } catch (err) {
        console.error("Online load failed, trying offline cache:", err.message);
        // Fallback to cached data when offline
        const cachedProds = await getCachedData("products");
        if (cachedProds) setProducts(cachedProds);
        const cachedTables = await getCachedData("tables");
        if (cachedTables) setTables(cachedTables);
        const cachedSettings = await getCachedData("settings");
        if (cachedSettings) {
          setShopSettings(cachedSettings);
          if (cachedSettings.productCategories?.length) { setProductCats(cachedSettings.productCategories); categoryMap = buildCategoryMap(cachedSettings.productCategories); menusType = [...cachedSettings.productCategories]; }
          if (cachedSettings.expenseCategories?.length) setExpenseCats(cachedSettings.expenseCategories);
        }
      }
    };
    loadData();
  }, [isAuthenticated]);

  // Auto-sync helper — uses ordersAPI.create()
  const doSync = useCallback(async () => {
    const count = await getPendingCount();
    if (count === 0) return;
    setSyncing(true);
    try {
      const results = await syncOrders((orderData) => ordersAPI.create(orderData));
      const synced = results.filter((r) => r.success).length;
      const remaining = await getPendingCount();
      setOfflineCount(remaining);
      if (synced > 0) playBeep();
    } catch (err) {
      console.error("Sync failed:", err);
    } finally {
      setSyncing(false);
    }
  }, []);

  // Online/Offline detection + auto-sync + periodic retry
  useEffect(() => {
    setIsOnline(navigator.onLine);
    getPendingCount().then(setOfflineCount).catch(() => {});

    const goOnline = () => { setIsOnline(true); doSync(); };
    const goOffline = () => { setIsOnline(false); };

    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);

    // Periodic retry every 30s when online with pending orders
    const retryInterval = setInterval(() => {
      if (navigator.onLine) {
        getPendingCount().then((c) => { if (c > 0) doSync(); });
      }
    }, 30000);

    // Sync on mount if online
    if (navigator.onLine) doSync();

    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      clearInterval(retryInterval);
    };
  }, [doSync]);

  // Refocus search
  const refocusSearch = useCallback(() => {
    if (searchRef.current) {
      searchRef.current.focus();
    }
  }, []);

  // ===== Derived product collections =====
  const catNameFor = useCallback((p) => categoryMap[p?.type] || "", []);

  // Quantity prefix support: "3*latte", "3 latte", "3x latte"
  const parsedQuery = useMemo(() => {
    const raw = searchText.trim();
    const m = raw.match(/^(\d{1,3})\s*[*x×]?\s+?(.*)$/i) || raw.match(/^(\d{1,3})\s*[*x×]\s*(.*)$/i);
    if (m && m[2] && m[2].trim().length > 0) {
      return { qty: Math.max(1, parseInt(m[1], 10)), text: m[2].trim() };
    }
    return { qty: 1, text: raw };
  }, [searchText]);

  // Fuzzy, token-based, ranked search — runs fully client-side against the preloaded menu
  const filteredProducts = useMemo(() => {
    const q = norm(parsedQuery.text);
    if (!q) return [];
    // Barcode / code path: long digit strings are a scanner, match exactly first
    if (/^\d{6,}$/.test(q)) {
      const exact = products.filter((p) => norm(p.barcode) === q || norm(p.code) === q || norm(p.sku) === q);
      if (exact.length) return exact;
    }
    const tokens = q.split(" ").filter(Boolean);
    const scored = [];
    for (const p of products) {
      const s = scoreProduct(p, tokens, catNameFor(p), 0);
      if (s >= 0) scored.push({ p, s });
    }
    scored.sort((a, b) => b.s - a.s);
    return scored.map((x) => x.p);
  }, [parsedQuery.text, products, catNameFor]);

  const quickProducts = useMemo(() => {
    const byId = new Map(products.map((p) => [p._id, p]));
    const out = [];
    const seen = new Set();
    for (const id of pinnedIds) { const p = byId.get(id); if (p && !seen.has(id)) { out.push(p); seen.add(id); } }
    for (const id of recentIds) { const p = byId.get(id); if (p && !seen.has(id)) { out.push(p); seen.add(id); } }
    return out.slice(0, 24);
  }, [pinnedIds, recentIds, products]);

  const recentProducts = useMemo(() => {
    const byId = new Map(products.map((p) => [p._id, p]));
    return recentIds.map((id) => byId.get(id)).filter(Boolean).slice(0, 8);
  }, [recentIds, products]);

  // Category list with live counts
  const categoryGrid = useMemo(() => menusType.map((cat, idx) => {
    const typeNum = idx + 1;
    return { name: cat, count: products.filter((p) => p.type === typeNum).length, emoji: getCategoryEmoji(cat), typeNum, idx };
  }), [products, productCats]); // eslint-disable-line react-hooks/exhaustive-deps

  // What the grid shows right now
  const gridProducts = useMemo(() => {
    if (searchText) return filteredProducts;
    if (currentCategory === -1) return quickProducts;
    if (currentCategory === null) return products;
    const inCat = products.filter((p) => p.type === currentCategory + 1);
    if (!currentBrand) return inCat;
    if (currentBrand === "__none__") return inCat.filter((p) => !(p.brand || "").trim());
    return inCat.filter((p) => (p.brand || "").trim().toLowerCase() === currentBrand.toLowerCase());
  }, [searchText, filteredProducts, currentCategory, currentBrand, quickProducts, products]);

  // Brands inside each category — shown as a sub-list under the open category
  const brandsByCategory = useMemo(() => {
    const map = {};
    for (const p of products) {
      const t = p.type;
      if (!map[t]) map[t] = { brands: new Map(), none: 0 };
      const raw = (p.brand || "").trim();
      if (!raw) { map[t].none++; continue; }
      // "coca-cola" and "Coca-Cola" are the same sub
      const b = [...map[t].brands.keys()].find((k) => k.toLowerCase() === raw.toLowerCase()) || raw;
      map[t].brands.set(b, (map[t].brands.get(b) || 0) + 1);
    }
    const out = {};
    for (const [t, v] of Object.entries(map)) {
      if (v.brands.size === 0) continue; // no brands in this category → no sub-list
      out[t] = { list: [...v.brands.entries()].sort((a, b) => a[0].localeCompare(b[0])), none: v.none };
    }
    return out;
  }, [products]);
  const openBrands = currentCategory !== null && currentCategory >= 0 ? brandsByCategory[currentCategory + 1] : null;

  // Columns in the item grid — keeps arrow-key navigation matching what's on screen
  const [gridCols, setGridCols] = useState(4);
  // true once the cashier has actually moved the grid highlight with an arrow key
  const [gridNav, setGridNav] = useState(false);
  useEffect(() => {
    const calc = () => {
      const w = window.innerWidth;
      // Must match the grid classes below (old layout: 3 / 4 / 5 / 4 / 5 columns)
      if (viewMode === "list") setGridCols(w < 1280 ? 1 : w < 1536 ? 2 : 3);
      else if (w < 640) setGridCols(3);
      else if (w < 768) setGridCols(4);
      else if (w < 1024) setGridCols(5);
      else if (w < 1280) setGridCols(4);
      else setGridCols(5);
    };
    calc();
    window.addEventListener("resize", calc);
    return () => window.removeEventListener("resize", calc);
  }, [viewMode]);

  // Keep keyboard selection in range; reset scroll only on category change (never on cart change)
  useEffect(() => { setSelectedIndex(0); setGridNav(false); }, [currentCategory, currentBrand]);
  useEffect(() => { setSelectedIndex(0); setGridNav(false); }, [searchText]);
  useEffect(() => {
    if (gridScrollRef.current) gridScrollRef.current.scrollTop = 0;
  }, [currentCategory]);

  // Compute bill totals
  const subtotal = billItems.reduce((sum, item) => sum + item.itemTotal, 0);
  const taxableAmount = Math.max(0, subtotal - discountAmount);
  const taxOn = shopSettings.taxEnabled && !shopSettings.inclusiveTax;
  const cgst = taxOn ? Math.round(taxableAmount * (shopSettings.cgstRate || 0) / 100 * 100) / 100 : 0;
  const sgst = taxOn ? Math.round(taxableAmount * (shopSettings.sgstRate || 0) / 100 * 100) / 100 : 0;
  const grandTotalRaw = subtotal - discountAmount + cgst + sgst;
  const grandTotal = shopSettings.roundOff ? Math.round(grandTotalRaw) : grandTotalRaw;
  const roundOffDelta = shopSettings.roundOff ? grandTotal - grandTotalRaw : 0;
  const totalQty = billItems.reduce((s, i) => s + (i.qty || 0), 0);

  const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  // Print thermal receipt in hidden iframe
  const printReceipt = (data) => {
    if (!data) return;
    const items = data.items || [];
    const itemRows = items.map((item) => {
      const qty = item.amount || item.qty || 1;
      const amt = (item.price * qty).toFixed(2);
      const name = esc(item.name.length > 22 ? item.name.slice(0, 22) : item.name);
      return `<tr><td style="text-align:left">${name}</td><td style="text-align:center">${qty}</td><td style="text-align:right">${item.price}</td><td style="text-align:right">${amt}</td></tr>`;
    }).join("");

    const disc = data.discount > 0 ? `<tr><td colspan="3" style="text-align:left">Discount</td><td style="text-align:right">-₹${data.discount.toFixed(2)}</td></tr>` : "";

    const html = `<!DOCTYPE html><html><head><title>Receipt</title>
<style>
  @page { size: 80mm auto; margin: 0; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Courier New', monospace; font-size: 12px; width: 72mm; margin: 0 auto; padding: 4mm; color: #000; }
  .center { text-align: center; }
  .bold { font-weight: bold; }
  .sep { border-top: 1px dashed #000; margin: 4px 0; }
  .sep2 { border-top: 2px solid #000; margin: 4px 0; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 1px 0; vertical-align: top; }
  .right { text-align: right; }
  .small { font-size: 10px; }
  .big { font-size: 16px; font-weight: bold; }
</style></head><body>
  <div class="center bold" style="font-size:14px;letter-spacing:1px;">${esc(shopSettings.shopName || "NELLAI KARUPATTI COFFEE")}</div>
  ${shopSettings.shopTagline ? `<div class="center small">${esc(shopSettings.shopTagline)}</div>` : ""}
  ${shopSettings.shopAddress ? `<div class="center small">${esc(shopSettings.shopAddress)}</div>` : ""}
  ${shopSettings.shopCity ? `<div class="center small">${esc(shopSettings.shopCity)}</div>` : ""}
  ${shopSettings.shopPhone ? `<div class="center small">Ph: ${esc(shopSettings.shopPhone)}</div>` : ""}
  ${shopSettings.gstNumber ? `<div class="center small">GSTIN: ${esc(shopSettings.gstNumber)}</div>` : ""}
  ${shopSettings.fssaiNumber ? `<div class="center small">FSSAI: ${esc(shopSettings.fssaiNumber)}</div>` : ""}
  <div class="sep2"></div>
  <div class="center bold">BILL</div>
  <div class="sep"></div>
  <table>
    <tr><td>Bill No: ${esc(data.billNo || "—")}</td><td class="right">Date: ${data.date || ""}</td></tr>
    <tr><td>Payment: ${esc((data.payment || "").toUpperCase())}</td><td class="right">Time: ${data.time || ""}</td></tr>
    <tr><td>Table: ${tableNo || "01"}</td><td class="right"></td></tr>
  </table>
  <div class="sep"></div>
  <table>
    <tr class="bold"><td style="text-align:left">Item</td><td style="text-align:center">Qty</td><td style="text-align:right">Rate</td><td style="text-align:right">Amt</td></tr>
  </table>
  <div class="sep"></div>
  <table>${itemRows}</table>
  <div class="sep"></div>
  <table>
    <tr><td colspan="3" style="text-align:left">Subtotal</td><td style="text-align:right">₹${data.subtotal?.toFixed(2) || "0.00"}</td></tr>
    ${disc}
    <tr class="small"><td colspan="3">CGST</td><td style="text-align:right">₹${cgst.toFixed(2)}</td></tr>
    <tr class="small"><td colspan="3">SGST</td><td style="text-align:right">₹${sgst.toFixed(2)}</td></tr>
  </table>
  <div class="sep2"></div>
  <table><tr class="big"><td>TOTAL</td><td style="text-align:right">₹${data.grandTotal?.toFixed(2) || "0.00"}</td></tr></table>
  <div class="sep2"></div>
  <div class="center" style="margin-top:6px;">
    <div class="bold">${esc(shopSettings.receiptFooter || "Thank You! Visit Again")} ☕</div>
  </div>
</body></html>`;

    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "none";
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || iframe.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
      setTimeout(() => document.body.removeChild(iframe), 2000);
    }, 300);
  };

  // Sound beep
  const playBeep = () => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 800;
      osc.type = "sine";
      gain.gain.setValueAtTime(0.3, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.1);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.1);
    } catch (e) {}
  };

  // =================================================================
  // CART ACTIONS — one tap = one item. No modal in the hot path.
  // Item shape is unchanged, so the order payload stays identical.
  // =================================================================
  const addProduct = useCallback((product, qty = 1, notes = "") => {
    if (!product) return;
    // Stock-tracked items can run out mid-service. Prepared items (trackStock
    // off) never block — a cup of tea is made to order.
    if (product.trackStock) {
      const available = Number(product.stock) || 0;
      const alreadyOnBill = billItemsRef.current
        .filter((b) => b.productId === product._id)
        .reduce((s, b) => s + b.qty, 0);
      if (alreadyOnBill + qty > available) {
        setNotice(
          available <= 0
            ? `${product.name} is out of stock`
            : `Only ${available} ${product.unit || "pcs"} of ${product.name} left${alreadyOnBill ? ` — ${alreadyOnBill} already on this bill` : ""}`
        );
        return;
      }
    }
    const unitPrice = product.price;
    setBillItems((prev) => {
      const existing = prev.findIndex(
        (item) => item.productId === product._id && (item.notes || "") === notes
      );
      if (existing >= 0) {
        const updated = [...prev];
        updated[existing] = { ...updated[existing], qty: updated[existing].qty + qty };
        updated[existing].itemTotal =
          updated[existing].unitPrice * updated[existing].qty + (updated[existing].addonsTotal || 0);
        return updated;
      }
      return [...prev, {
        id: Date.now() + Math.random(), productId: product._id, name: product.name,
        variant: null, addons: "", qty, unitPrice, addonsTotal: 0,
        itemTotal: unitPrice * qty, notes,
      }];
    });
    // remember for the Recent strip
    setRecentIds((prev) => [product._id, ...prev.filter((id) => id !== product._id)].slice(0, 12));
    playBeep();
  }, []);

  /** Tile / search-result tap → straight into the cart, search cleared, focus back. */
  const selectProduct = useCallback((product, qty = 1) => {
    addProduct(product, qty, "");
    setSearchText("");
    refocusSearch();
  }, [addProduct, refocusSearch]);

  // Update bill item
  const updateBillItem = (index, changes) => {
    setBillItems((prev) => {
      const updated = [...prev];
      updated[index] = { ...updated[index], ...changes };
      updated[index].itemTotal =
        updated[index].unitPrice * updated[index].qty +
        updated[index].addonsTotal;
      return updated;
    });
  };

  // Remove bill item — instant, with a 6s undo instead of a confirm dialog
  const removeBillItem = (index) => {
    setBillItems((prev) => {
      const removed = prev[index];
      if (removed) pushUndo(`Removed ${removed.name}`, prev);
      return prev.filter((_, i) => i !== index);
    });
  };

  /** Stepper down: at qty 1 the next press removes the line (with undo). */
  const decrementLine = (index) => {
    const item = billItems[index];
    if (!item) return;
    if (item.qty <= 1) removeBillItem(index);
    else updateBillItem(index, { qty: item.qty - 1 });
  };

  // Clear bill
  const clearBill = () => {
    setBillItems([]);
    setTableNo("");
    setOrderType("dine-in");
    setCustomer(null);
    setDiscountAmount(0);
    setDiscountCode("");
    setRadioChecked("cash");
    setCashReceived("");
    setActivePopup(null);
    setActiveBillTab(0);
    setSelectedBillIndex(-1);
    setBillFocused(false);
    // Clear persisted bill data
    try { localStorage.removeItem("pos_bill"); localStorage.removeItem("pos_table"); localStorage.removeItem("pos_orderType"); localStorage.removeItem("pos_discount"); } catch {}
    refocusSearch();
  };

  /** Clearing a non-empty cart is destructive and not undoable → it gets the one confirm. */
  const requestClearBill = () => {
    if (billItems.length === 0) { clearBill(); return; }
    setConfirmClear(true);
  };

  // Search input handler — just update text, no auto-add
  const handleSearchChange = (e) => {
    setSearchText(e.target.value);
  };

  // Search key down — Enter adds the top result straight to the cart
  const handleSearchKeyDown = (e) => {
    if (searchText && filteredProducts.length > 0) {
      if (e.key === "ArrowDown") { e.preventDefault(); setSelectedIndex((p) => Math.min(filteredProducts.length - 1, p + 1)); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setSelectedIndex((p) => Math.max(0, p - 1)); return; }
      if (e.key === "Enter") {
        e.preventDefault();
        const product = filteredProducts[selectedIndex] || filteredProducts[0];
        if (product) selectProduct(product, parsedQuery.qty);
        return;
      }
    }
    // Empty search → arrows walk the visible grid, Enter adds the highlighted tile.
    // Enter only fires once an arrow has actually moved the highlight, so a stray
    // Enter on an untouched grid can't punch a random item onto the bill.
    if (!searchText && gridProducts.length > 0) {
      if (e.key === "ArrowDown") { e.preventDefault(); setGridNav(true); setSelectedIndex((p) => Math.min(gridProducts.length - 1, p + gridCols)); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setGridNav(true); setSelectedIndex((p) => Math.max(0, p - gridCols)); return; }
      if (e.key === "ArrowRight") { e.preventDefault(); setGridNav(true); setSelectedIndex((p) => Math.min(gridProducts.length - 1, p + 1)); return; }
      if (e.key === "ArrowLeft") { e.preventDefault(); setGridNav(true); setSelectedIndex((p) => Math.max(0, p - 1)); return; }
      if (e.key === "Enter" && gridNav) {
        e.preventDefault();
        const product = gridProducts[selectedIndex];
        if (product) selectProduct(product, 1);
        return;
      }
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (searchText) setSearchText("");
      else if (currentCategory !== null) setCurrentCategory(null);
      return;
    }
  };

  // === GLOBAL KEYBOARD SHORTCUTS ===
  useEffect(() => {
    const handler = (e) => {
      // Alt held → reveal shortcut hints inline
      if (e.key === "Alt") setAltHeld(true);

      // Shortcut overlay owns the keyboard while open — Esc or F1 closes it
      if (showShortcuts) {
        if (e.key === "Escape" || e.key === "F1") {
          e.preventDefault();
          setShowShortcuts(false);
          refocusSearch();
        }
        return;
      }

      // Confirm-clear dialog owns the keyboard while open
      if (confirmClear) {
        if (e.key === "Escape") { e.preventDefault(); setConfirmClear(false); }
        if (e.key === "Enter") { e.preventDefault(); setConfirmClear(false); clearBill(); }
        return;
      }

      // Line editor owns the keyboard while open
      if (lineEditor) {
        if (e.key === "Escape") { e.preventDefault(); setLineEditor(null); refocusSearch(); }
        return;
      }

      // Inside popup → let popup handle its own keys
      if (activePopup) {
        if (activePopup === "complete") {
          if (e.key === "p" || e.key === "P") { e.preventDefault(); printReceipt(receiptData); return; }
          if (e.key === "w" || e.key === "W") {
            e.preventDefault();
            if (receiptData) {
              const msg = encodeURIComponent(`Receipt from Karupatti Coffee\nBill: ${receiptData.billNo}\nTotal: ₹${receiptData.grandTotal?.toFixed(0)}\nView: ${window.location.origin}/receipt/${receiptData.id}`);
              window.open(`https://wa.me/?text=${msg}`, "_blank");
            }
            return;
          }
          if (e.key === "Enter" || e.key === " " || e.key === "Escape") {
            e.preventDefault(); clearBill(); setActivePopup(null); setBillFocused(false); refocusSearch();
            return;
          }
          return;
        }
        if (e.key === "Escape") { e.preventDefault(); setActivePopup(null); setBillFocused(false); refocusSearch(); }
        return;
      }

      // --- F-keys. preventDefault matters: F5 would reload and lose the order. ---
      if (e.key === "F1") { e.preventDefault(); setShowShortcuts((s) => !s); return; }
      if (e.key === "F3") { e.preventDefault(); setActivePopup("customer"); return; }
      if (e.key === "F5") { e.preventDefault(); holdCurrentBill(); return; }
      if (e.key === "F6") { e.preventDefault(); setActivePopup("held"); return; }
      if (e.key === "F8") { e.preventDefault(); if (receiptData) printReceipt(receiptData); return; }
      if (e.key === "F9") { e.preventDefault(); setActivePopup("discount"); return; }
      if (e.key === "F10") { e.preventDefault(); if (billItems.length) setActivePopup("payment"); return; }
      if (e.key === "F11") { e.preventDefault(); setActivePopup("table"); return; }
      if (e.key === "F12") { e.preventDefault(); setActivePopup("shift"); return; }
      // Alt aliases — browsers own some F-keys, these always work
      if (e.altKey && (e.key === "p" || e.key === "P")) { e.preventDefault(); if (billItems.length) setActivePopup("payment"); return; }
      if (e.altKey && (e.key === "s" || e.key === "S")) { e.preventDefault(); setBillFocused(false); refocusSearch(); return; }
      if (e.altKey && (e.key === "c" || e.key === "C")) { e.preventDefault(); setActivePopup("customer"); return; }
      if (e.altKey && (e.key === "h" || e.key === "H")) { e.preventDefault(); holdCurrentBill(); return; }
      // Ctrl+Z → undo last cart action (but let text fields keep their own undo)
      const typing = e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA";
      if (!typing && (e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z")) { e.preventDefault(); doUndo(); return; }

      // Tab → switch between search side and bill side
      if (e.key === "Tab" && !e.target.closest("[data-popup]")) {
        e.preventDefault();
        if (billFocused) {
          setBillFocused(false);
          setSelectedBillIndex(-1);
          refocusSearch();
        } else if (billItems.length > 0) {
          setBillFocused(true);
          setSelectedBillIndex(0);
          searchRef.current?.blur();
        }
        return;
      }

      // === BILL FOCUSED: arrows navigate, +/- adjust, Del removes ===
      if (billFocused && billItems.length > 0) {
        if (e.key === "ArrowDown") { e.preventDefault(); setSelectedBillIndex((p) => Math.min(billItems.length - 1, p + 1)); return; }
        if (e.key === "ArrowUp") { e.preventDefault(); setSelectedBillIndex((p) => Math.max(0, p - 1)); return; }
        if ((e.key === "+" || e.key === "=") && selectedBillIndex >= 0) {
          e.preventDefault(); updateBillItem(selectedBillIndex, { qty: billItems[selectedBillIndex].qty + 1 }); return;
        }
        if (e.key === "-" && selectedBillIndex >= 0) {
          e.preventDefault(); decrementLine(selectedBillIndex); return;
        }
        if ((e.key === "Delete" || e.key === "Backspace") && selectedBillIndex >= 0) {
          e.preventDefault();
          removeBillItem(selectedBillIndex);
          setSelectedBillIndex((p) => Math.max(0, p - 1));
          if (billItems.length - 1 <= 0) { setBillFocused(false); refocusSearch(); }
          return;
        }
        // Odoo convention: Q = quantity, N = note on the selected line
        if ((e.key === "q" || e.key === "Q" || e.key === "n" || e.key === "N") && selectedBillIndex >= 0) {
          e.preventDefault(); setLineEditor({ index: selectedBillIndex }); return;
        }
        if (e.key === "Escape") { e.preventDefault(); setBillFocused(false); setSelectedBillIndex(-1); refocusSearch(); return; }
        return;
      }

      // Don't capture normal typing in inputs (F-keys above already handled)
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;

      if (e.key === "/") { e.preventDefault(); setBillFocused(false); refocusSearch(); return; }
      if (e.key === "Escape") { e.preventDefault(); setBillFocused(false); refocusSearch(); return; }
    };
    const upHandler = (e) => { if (e.key === "Alt") setAltHeld(false); };
    const blurHandler = () => setAltHeld(false);
    window.addEventListener("keydown", handler);
    window.addEventListener("keyup", upHandler);
    window.addEventListener("blur", blurHandler);
    return () => {
      window.removeEventListener("keydown", handler);
      window.removeEventListener("keyup", upHandler);
      window.removeEventListener("blur", blurHandler);
    };
  }, [activePopup, billItems, billFocused, selectedBillIndex, refocusSearch, receiptData, printReceipt, clearBill, updateBillItem, removeBillItem, confirmClear, lineEditor, doUndo, holdCurrentBill, showShortcuts]);

  // =================================================================
  // PLACE ORDER — payload unchanged. Guarded against double-submit by a
  // ref (survives re-render) + a stable idempotency key reused on retry.
  // =================================================================
  const placeOrder = async () => {
    if (billItems.length === 0) { setOrderError("Bill is empty"); return; }
    if (inFlightRef.current) return;             // hard guard: a second click cannot get through
    inFlightRef.current = true;

    setSaving(true);
    setOrderError(null);

    if (!idempotencyRef.current) {
      idempotencyRef.current =
        (typeof crypto !== "undefined" && crypto.randomUUID)
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    const orderItems = billItems.map((item) => {
      const entry = { name: item.name, price: item.unitPrice, amount: item.qty, notes: item.notes || "" };
      if (item.productId && /^[a-fA-F0-9]{24}$/.test(item.productId)) entry.productId = item.productId;
      if (item.variant) entry.selectedVariant = { name: item.variant, price: item.unitPrice };
      return entry;
    });

    const payload = {
      order: orderItems,
      total: subtotal,
      discount: discountAmount,
      grandTotal,
      paymentMethod: radioChecked.charAt(0).toUpperCase() + radioChecked.slice(1),
      tableNo: tableNo || "01",
    };

    const now = new Date();

    // === OFFLINE MODE: queue order locally ===
    if (!navigator.onLine) {
      try {
        const tempId = await queueOrder(payload);
        const count = await getPendingCount();
        setOfflineCount(count);
        setReceiptData({
          id: tempId,
          billNo: tempId,
          invoiceNumber: "Offline — will sync",
          items: orderItems,
          grandTotal, subtotal,
          discount: discountAmount,
          payment: radioChecked,
          date: now.toLocaleDateString("en-IN"),
          time: now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
          offline: true,
        });
        setOrderSaved(true);
        setActivePopup("complete");
        playBeep();
        idempotencyRef.current = null;
      } catch (err) {
        setOrderError("Failed to queue offline order");
      }
      setSaving(false);
      inFlightRef.current = false;
      return;
    }

    // === ONLINE MODE: send to API ===
    try {
      const data = await ordersAPI.create(payload);

      setLastOrderId(data.id);
      setReceiptData({
        id: data.id,
        billNo: data.billNo || data.orderNumber || "—",
        invoiceNumber: data.invoiceNumber || data.billNo,
        items: orderItems,
        grandTotal, subtotal,
        discount: discountAmount,
        payment: radioChecked,
        date: now.toLocaleDateString("en-IN"),
        time: now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
      });
      setOrderSaved(true);
      setActivePopup("complete");
      setSaving(false);
      playBeep();
      idempotencyRef.current = null;               // settled — next order gets a fresh key
    } catch (err) {
      setOrderError(err.message || "Failed to save order");
      setSaving(false);
      // keep the same idempotency key so a retry is recognised as the same attempt
    } finally {
      inFlightRef.current = false;
    }
  };

  const handleLogout = () => {
    clearAuth();
    router.push("/");
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gray-50">
        <div className="text-center">
          <div className="animate-spin w-10 h-10 border-4 border-coffee border-t-transparent rounded-full mx-auto mb-4"></div>
          <p className="text-gray-600">Loading POS...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return null;
  }

  const categoryProducts = gridProducts;

  return (
    <div style={{ display: "flex", height: "100dvh", overflow: "hidden" }} className="bg-gray-100">
      {/* Tabular figures keep prices from jittering as they update, and columns aligned */}
      <style dangerouslySetInnerHTML={{ __html: `
        .tnum { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }
        .no-scrollbar::-webkit-scrollbar { display: none; }
        .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
        .pos-tile:active { transform: scale(0.97); }
      ` }} />

      <Sidebar
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        currentPage={0}
        userRole={userRole}
        setCurrentPage={(page) => {
          setSidebarOpen(false);
          if (page === 0) { requestClearBill(); return; }
          if (page === "dashboard") { router.push("/dashboard"); return; }
          if (page === "receipts") { router.push("/viewreceipts"); return; }
          if (page === "kitchen") { router.push("/kitchen"); return; }
          if (page === "reports") { router.push("/reports"); return; }
          if (page === "inventory") { router.push("/inventory"); return; }
          if (page === "cashbook") { router.push("/cashbook"); return; }
          if (page === 3) { setActivePopup("products"); return; }
          if (page === 4) { setActivePopup("salesSummary"); return; }
          if (page === 5) { setActivePopup("dailyReport"); return; }
          if (page === 6) { setActivePopup("dailyExpense"); return; }
          if (page === "settings") { setActivePopup("settings"); return; }
          if (page === "tables") { setActivePopup("table"); return; }
          if (page === "shifts") { setActivePopup("shift"); return; }
        }}
        onLogout={handleLogout}
      />

      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, zoom: fontScale }}>
        {/* ============================= TOP BAR ============================= */}
        <header className="bg-coffee-dark text-cream px-3 sm:px-4 h-14 flex items-center justify-between border-b border-black/20 shadow-sm flex-shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className="p-2.5 hover:bg-white/10 rounded-lg transition -ml-1"
              title="Menu"
            >
              <Bars4Icon className="w-6 h-6" />
            </button>
            <h1 className="font-display font-bold text-lg hidden sm:block">POS</h1>

            {tableNo && (
              <button onClick={() => setActivePopup("table")}
                className="hidden sm:flex items-center gap-1 bg-accent text-coffee-dark px-3 h-9 rounded-lg font-bold text-sm">
                Table {tableNo}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 text-sm">
            {/* Honest connection indicator with queue depth */}
            <div className={`flex items-center gap-1.5 px-2.5 h-8 rounded-full text-xs font-bold ${
              isOnline ? "bg-green-500/20 text-green-300" : "bg-red-500/20 text-red-200"
            }`}>
              <span className={`w-2 h-2 rounded-full ${isOnline ? "bg-green-400" : "bg-red-400 animate-pulse"}`} />
              {syncing ? "Syncing…" : isOnline ? "Online" : `Offline${offlineCount > 0 ? ` · ${offlineCount}` : ""}`}
            </div>

            {/* Font scale — matters more than dark mode for older cashiers */}
            <button
              onClick={() => setFontScale((f) => (f === 1 ? 1.15 : f === 1.15 ? 1.3 : 1))}
              className="hidden sm:flex items-center justify-center w-9 h-9 rounded-lg hover:bg-white/10 transition font-bold text-xs"
              title="Text size"
            >
              A{fontScale > 1 ? "+" : ""}
            </button>

            <button
              onClick={() => setShowShortcuts(true)}
              className="hidden sm:flex items-center justify-center w-9 h-9 rounded-lg hover:bg-white/10 transition text-xs font-bold"
              title="Keyboard shortcuts (F1)"
            >
              ?
            </button>

            <div className="hidden md:flex items-center gap-1.5 pl-2 border-l border-white/20">
              <HiUser className="w-4 h-4 opacity-70" />
              <span className="text-xs">{cashier}</span>
              {shift && <HiClock className="w-4 h-4 text-yellow-300" title="Shift active" />}
            </div>
          </div>
        </header>

        {/* ===================== MAIN: 3-PANE POS LAYOUT ===================== */}
        <div className="flex-1 flex overflow-hidden min-h-0">

          {/* ---------- PANE 1: CATEGORY RAIL (persistent — items stay 1 tap away) ---------- */}
          <aside className="hidden lg:flex flex-col w-[150px] xl:w-[170px] 2xl:w-[190px] flex-shrink-0 bg-white border-r border-gray-200">
            <div className="flex-1 overflow-y-auto p-2 space-y-1.5 no-scrollbar">
              <RailButton
                active={currentCategory === null && !searchText}
                onClick={() => { setCurrentCategory(null); setSearchText(""); refocusSearch(); }}
                emoji="🗂️" label="All Items" count={products.length}
              />
              {quickProducts.length > 0 && (
                <RailButton
                  active={currentCategory === -1}
                  onClick={() => { setCurrentCategory(-1); setSearchText(""); refocusSearch(); }}
                  emoji="⭐" label="Quick" count={quickProducts.length} highlight
                />
              )}
              <div className="h-px bg-gray-200 my-1.5" />
              {categoryGrid.map((cat) => (
                <div key={cat.name}>
                  <RailButton
                    active={currentCategory === cat.idx && !currentBrand}
                    onClick={() => { setCurrentCategory(cat.idx); setCurrentBrand(""); setSearchText(""); refocusSearch(); }}
                    emoji={cat.emoji} label={cat.name} count={cat.count}
                    hasSub={Boolean(brandsByCategory[cat.idx + 1])} open={currentCategory === cat.idx}
                  />
                  {currentCategory === cat.idx && openBrands && (
                    <div className="mt-1 ml-2 pl-2 border-l-2 border-coffee/20 space-y-1">
                      {openBrands.list.map(([b, n]) => (
                        <SubButton key={b} active={currentBrand === b} label={b} count={n}
                          onClick={() => { setCurrentBrand(b); setSearchText(""); refocusSearch(); }} />
                      ))}
                      {openBrands.none > 0 && (
                        <SubButton active={currentBrand === "__none__"} label="Others" count={openBrands.none}
                          onClick={() => { setCurrentBrand("__none__"); setSearchText(""); refocusSearch(); }} />
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
            {/* Categories & brands are managed in Inventory — changes apply to every product in them */}
            <div className="flex-shrink-0 p-2 border-t border-gray-200 space-y-1.5">
              <button
                onClick={() => router.push("/inventory?tab=categories")}
                className="w-full h-10 px-2 rounded-lg border-2 border-dashed border-gray-300 text-[12px] font-bold text-gray-600 hover:border-coffee hover:text-coffee transition"
              >
                ⚙ Manage categories
              </button>
              <button
                onClick={() => router.push("/inventory?tab=brands")}
                className="w-full h-10 px-2 rounded-lg border-2 border-dashed border-gray-300 text-[12px] font-bold text-gray-600 hover:border-coffee hover:text-coffee transition"
              >
                ⚙ Manage brands
              </button>
            </div>
          </aside>

          {/* ---------- PANE 2: SEARCH + ITEM GRID ---------- */}
          <main className={`flex-1 flex flex-col min-w-0 overflow-hidden ${mobilePane === "cart" ? "hidden lg:flex" : "flex"}`}>
            {/* Search — autofocused, Enter adds the top result */}
            <div className="p-2.5 bg-white border-b border-gray-200 flex-shrink-0">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <HiSearch className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 pointer-events-none" />
                  <input
                    ref={searchRef}
                    value={searchText}
                    onChange={handleSearchChange}
                    onKeyDown={handleSearchKeyDown}
                    placeholder="Search item, code or scan barcode…   (try 3 tea)"
                    className="w-full pl-11 pr-24 h-12 bg-gray-50 border-2 border-gray-200 rounded-xl text-base focus:ring-2 focus:ring-coffee/30 focus:border-coffee focus:bg-white outline-none transition"
                    autoFocus
                  />
                  {searchText ? (
                    <button onClick={() => { setSearchText(""); refocusSearch(); }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center rounded-lg hover:bg-gray-200 text-gray-500">
                      <HiX className="w-5 h-5" />
                    </button>
                  ) : (
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-gray-400 font-semibold hidden sm:block">
                      press /
                    </span>
                  )}
                </div>

                {/* Grid / list toggle — long menus read better as a list */}
                <button
                  onClick={() => setViewMode((v) => (v === "grid" ? "list" : "grid"))}
                  className="hidden sm:flex w-12 h-12 items-center justify-center rounded-xl border-2 border-gray-200 bg-white hover:bg-gray-50 text-gray-600 transition flex-shrink-0"
                  title={viewMode === "grid" ? "Switch to list view" : "Switch to grid view"}
                >
                  {viewMode === "grid" ? <HiViewList className="w-5 h-5" /> : <HiViewGrid className="w-5 h-5" />}
                </button>
              </div>

              {/* Category chips — the rail's stand-in on tablets/phones */}
              <div className="lg:hidden flex gap-2 overflow-x-auto no-scrollbar mt-2.5 pb-0.5">
                <Chip active={currentCategory === null && !searchText} onClick={() => { setCurrentCategory(null); setSearchText(""); }} label="All" count={products.length} />
                {quickProducts.length > 0 && (
                  <Chip active={currentCategory === -1} onClick={() => { setCurrentCategory(-1); setSearchText(""); }} label="⭐ Quick" count={quickProducts.length} />
                )}
                {categoryGrid.map((cat) => (
                  <Chip key={cat.name} active={currentCategory === cat.idx} onClick={() => { setCurrentCategory(cat.idx); setSearchText(""); }} label={`${cat.emoji} ${cat.name}`} count={cat.count} />
                ))}
              </div>
              {openBrands && !searchText && (
                <div className="lg:hidden flex gap-1.5 overflow-x-auto no-scrollbar mt-2 pb-0.5">
                  <Chip active={!currentBrand} onClick={() => setCurrentBrand("")} label="All brands" count={categoryGrid.find((c) => c.idx === currentCategory)?.count || 0} />
                  {openBrands.list.map(([b, n]) => (
                    <Chip key={b} active={currentBrand === b} onClick={() => setCurrentBrand(b)} label={b} count={n} />
                  ))}
                  {openBrands.none > 0 && (
                    <Chip active={currentBrand === "__none__"} onClick={() => setCurrentBrand("__none__")} label="Others" count={openBrands.none} />
                  )}
                </div>
              )}
            </div>

            {/* Recent strip — during a rush the same few items repeat; 2 taps becomes 1 */}
            {!searchText && recentProducts.length > 0 && (
              <div className="flex-shrink-0 bg-amber-50/70 border-b border-amber-100 px-2.5 py-2">
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                  <span className="text-[11px] font-bold text-amber-700 uppercase tracking-wide flex-shrink-0 pr-1">Recent</span>
                  {recentProducts.map((p) => (
                    <button
                      key={`r-${p._id}`}
                      onClick={() => selectProduct(p, 1)}
                      className="pos-tile flex-shrink-0 h-11 px-3.5 rounded-lg bg-white border border-amber-200 hover:border-amber-400 hover:bg-amber-50 transition text-sm font-semibold text-gray-800 flex items-center gap-2"
                    >
                      <span className="truncate max-w-[130px]">{p.name}</span>
                      <span className="tnum text-coffee font-bold">₹{p.price}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Item grid — the only thing that scrolls here */}
            <div ref={gridScrollRef} className="flex-1 overflow-y-auto p-2.5 min-h-0">
              {searchText && (
                <p className="text-sm text-gray-500 mb-2 px-0.5">
                  {gridProducts.length === 0
                    ? <>No item matches <span className="font-semibold text-gray-700">“{parsedQuery.text}”</span></>
                    : <><span className="font-semibold text-gray-700">{gridProducts.length}</span> result{gridProducts.length > 1 ? "s" : ""} — <span className="font-semibold text-coffee">Enter</span> adds the first{parsedQuery.qty > 1 ? <> (×{parsedQuery.qty})</> : null}</>}
                </p>
              )}

              {gridProducts.length === 0 && !searchText ? (
                <div className="h-full flex items-center justify-center text-gray-400">
                  <p className="text-base">No items in this category</p>
                </div>
              ) : viewMode === "list" ? (
                <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-2">
                  {gridProducts.map((product, idx) => (
                    <ProductRow
                      key={product._id}
                      product={product}
                      isSelected={selectedIndex === idx}
                      onAdd={() => selectProduct(product, searchText ? parsedQuery.qty : 1)}
                      pinned={pinnedIds.includes(product._id)}
                      onTogglePin={() => setPinnedIds((prev) => prev.includes(product._id) ? prev.filter((i) => i !== product._id) : [product._id, ...prev].slice(0, 12))}
                      inCart={billItems.filter((b) => b.productId === product._id).reduce((s, b) => s + b.qty, 0)}
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-4 xl:grid-cols-5 gap-1.5 sm:gap-2">
                  {gridProducts.map((product, idx) => (
                    <ProductCard
                      key={product._id}
                      product={product}
                      isSelected={selectedIndex === idx}
                      onClick={() => selectProduct(product, searchText ? parsedQuery.qty : 1)}
                      pinned={pinnedIds.includes(product._id)}
                      onTogglePin={() => setPinnedIds((prev) => prev.includes(product._id) ? prev.filter((i) => i !== product._id) : [product._id, ...prev].slice(0, 12))}
                      inCart={billItems.filter((b) => b.productId === product._id).reduce((s, b) => s + b.qty, 0)}
                    />
                  ))}
                </div>
              )}
              <div className="h-24 lg:h-2" />
            </div>
          </main>

          {/* ---------- PANE 3: CART (fixed header · scrolling body · pinned footer) ---------- */}
          <aside className={`${mobilePane === "cart" ? "flex" : "hidden"} lg:flex w-full lg:w-[380px] xl:w-[400px] 2xl:w-[430px] flex-shrink-0 flex-col bg-white border-l border-gray-200`}>
            <BillArea
              billItems={billItems}
              subtotal={subtotal}
              discountAmount={discountAmount}
              cgst={cgst}
              sgst={sgst}
              roundOffDelta={roundOffDelta}
              grandTotal={grandTotal}
              totalQty={totalQty}
              tableNo={tableNo}
              orderType={orderType}
              setOrderType={setOrderType}
              customer={customer}
              shopSettings={shopSettings}
              removeBillItem={removeBillItem}
              updateBillItem={updateBillItem}
              decrementLine={decrementLine}
              onEditLine={(i) => setLineEditor({ index: i })}
              selectedBillIndex={selectedBillIndex}
              billFocused={billFocused}
              setSelectedBillIndex={setSelectedBillIndex}
              setBillFocused={setBillFocused}
              onPay={() => billItems.length > 0 && setActivePopup("payment")}
              onDiscount={() => setActivePopup("discount")}
              onTable={() => setActivePopup("table")}
              onCustomer={() => setActivePopup("customer")}
              onClear={requestClearBill}
              heldBills={heldBills}
              onHoldBill={holdCurrentBill}
              onResumeBill={resumeHeldBill}
              onDeleteHeldBill={deleteHeldBill}
              altHeld={altHeld}
            />
          </aside>
        </div>

        {/* ---------- MOBILE BOTTOM BAR ---------- */}
        <div className="lg:hidden flex-shrink-0 bg-coffee-dark text-cream px-3 h-[72px] flex items-center gap-2 border-t border-black/20 z-20">
          <button
            onClick={() => setMobilePane(mobilePane === "cart" ? "items" : "cart")}
            className="flex flex-col items-start justify-center px-3 h-14 rounded-xl bg-white/10 active:bg-white/20 transition min-w-[104px]"
          >
            <span className="text-[11px] opacity-70 leading-tight">{mobilePane === "cart" ? "Back to items" : "View cart"}</span>
            <span className="text-base font-bold leading-tight tnum">{totalQty} item{totalQty === 1 ? "" : "s"}</span>
          </button>

          <div className="flex-1 text-right pr-1">
            <p className="text-[11px] opacity-70 leading-tight">Total</p>
            <p className="text-2xl font-bold leading-tight tnum">₹{grandTotal.toFixed(0)}</p>
          </div>

          {/* While the cart pane is open it already carries Hold and Pay —
              repeating them here would just be two of everything. */}
          {mobilePane !== "cart" && (
            <>
              {billItems.length > 0 && (
                <button
                  onClick={holdCurrentBill}
                  className="h-14 px-3.5 rounded-xl bg-amber-500 text-white font-bold text-sm active:bg-amber-600 transition"
                >
                  Hold
                </button>
              )}
              <button
                onClick={() => billItems.length > 0 && setActivePopup("payment")}
                disabled={billItems.length === 0}
                className="h-14 px-6 rounded-xl bg-green-500 text-white font-extrabold text-base active:bg-green-600 transition disabled:opacity-40"
              >
                PAY
              </button>
            </>
          )}
        </div>
      </div>

      {/* ============================ OVERLAYS ============================ */}

      {/* Stock / validation notice */}
      {notice && (
        <div className="fixed bottom-24 lg:bottom-6 left-1/2 -translate-x-1/2 z-[60] flex items-center gap-2.5 bg-red-600 text-white px-4 h-14 rounded-xl shadow-2xl animate-fade-in max-w-[92vw]">
          <HiExclamationCircle className="w-5 h-5 flex-shrink-0" />
          <span className="text-sm font-bold">{notice}</span>
        </div>
      )}

      {/* Undo toast — replaces confirm dialogs for reversible cart edits */}
      {undoToast && (
        <div className="fixed bottom-24 lg:bottom-6 left-1/2 -translate-x-1/2 z-[60] flex items-center gap-3 bg-gray-900 text-white pl-4 pr-2 h-14 rounded-xl shadow-2xl animate-fade-in">
          <span className="text-sm font-medium">{undoToast.message}</span>
          <button onClick={doUndo}
            className="h-10 px-4 rounded-lg bg-white/15 hover:bg-white/25 font-bold text-sm transition">
            Undo
          </button>
          <button onClick={() => setUndoToast(null)} className="w-10 h-10 flex items-center justify-center rounded-lg hover:bg-white/10">
            <HiX className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Clear-cart confirm — names the count and total, action-labelled buttons */}
      {confirmClear && (
        <div className="fixed inset-0 bg-black/50 z-[70] flex items-center justify-center p-4" onClick={() => setConfirmClear(false)}>
          <div className="bg-white rounded-2xl p-6 w-full max-w-[400px] shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-xl font-bold text-gray-900 mb-1.5">
              Clear {billItems.length} item{billItems.length === 1 ? "" : "s"} (₹{grandTotal.toFixed(0)})?
            </h3>
            <p className="text-sm text-gray-500 mb-5">This bill cannot be brought back. To keep it for later, hold it instead.</p>
            <div className="flex flex-col gap-2">
              <button onClick={() => { setConfirmClear(false); holdCurrentBill(); }}
                className="w-full h-12 rounded-xl border-2 border-amber-300 bg-amber-50 text-amber-800 font-bold hover:bg-amber-100 transition">
                Hold bill instead
              </button>
              <div className="flex gap-2 pt-1">
                <button onClick={() => setConfirmClear(false)}
                  className="flex-1 h-12 rounded-xl border-2 border-gray-200 text-gray-700 font-bold hover:bg-gray-50 transition">
                  Keep bill
                </button>
                <button onClick={() => { setConfirmClear(false); clearBill(); }}
                  className="flex-1 h-12 rounded-xl bg-red-500 text-white font-bold hover:bg-red-600 transition">
                  Clear bill
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Line editor — qty, note and line discount, opened deliberately */}
      {lineEditor && billItems[lineEditor.index] && (
        <LineEditorPopup
          item={billItems[lineEditor.index]}
          onClose={() => { setLineEditor(null); refocusSearch(); }}
          onSave={(changes) => { updateBillItem(lineEditor.index, changes); setLineEditor(null); refocusSearch(); }}
          onRemove={() => { removeBillItem(lineEditor.index); setLineEditor(null); refocusSearch(); }}
        />
      )}

      {/* Shortcut overlay (F1) */}
      {showShortcuts && <ShortcutsPopup onClose={() => { setShowShortcuts(false); refocusSearch(); }} />}

      {activePopup === "payment" && (
        <PaymentPopup
          billItems={billItems}
          grandTotal={grandTotal}
          subtotal={subtotal}
          discountAmount={discountAmount}
          radioChecked={radioChecked}
          setRadioChecked={setRadioChecked}
          cashReceived={cashReceived}
          setCashReceived={setCashReceived}
          onClose={() => setActivePopup(null)}
          onPay={placeOrder}
          saving={saving}
          orderError={orderError}
          tableNo={tableNo}
        />
      )}

      {activePopup === "complete" && (
        <OrderCompletePopup
          receiptData={receiptData}
          onNewOrder={() => {
            clearBill();
            setActivePopup(null);
          }}
          onPrint={() => printReceipt(receiptData)}
        />
      )}

      {activePopup === "table" && (
        <TablePopup
          tables={tables}
          tableNo={tableNo}
          setTableNo={setTableNo}
          onClose={() => setActivePopup(null)}
        />
      )}

      {activePopup === "customer" && (
        <CustomerPopup
          customer={customer}
          setCustomer={setCustomer}
          onClose={() => setActivePopup(null)}
        />
      )}

      {activePopup === "discount" && (
        <DiscountPopup
          discountAmount={discountAmount}
          setDiscountAmount={setDiscountAmount}
          discountCode={discountCode}
          setDiscountCode={setDiscountCode}
          subtotal={subtotal}
          onClose={() => setActivePopup(null)}
        />
      )}

      {activePopup === "held" && (
        <HeldOrdersPopup onClose={() => setActivePopup(null)} />
      )}

      {activePopup === "shift" && (
        <ShiftPopup shift={shift} onClose={() => setActivePopup(null)} />
      )}

      {activePopup === "settings" && (
        <SettingsPopup onClose={() => setActivePopup(null)} onSave={(s) => { if (s) setShopSettings(s); }} />
      )}

      {activePopup === "products" && (
        <ProductsPopup onClose={() => { setActivePopup(null); refocusSearch(); }} onProductsChanged={() => {
          productsAPI.getAll({ available: true }).then((prods) => {
            setProducts(prods.map((p) => ({ ...p, imageUrl: cleanUrl(p.imageUrl) })));
          });
        }} productCats={productCats} onCatsChange={(cats) => { setProductCats(cats); categoryMap = buildCategoryMap(cats); menusType = [...cats]; }} />
      )}

      {activePopup === "salesSummary" && <SalesSummaryPopup onClose={() => setActivePopup(null)} />}
      {activePopup === "dailyReport" && <DailyReportPopup onClose={() => setActivePopup(null)} />}
      {activePopup === "dailyExpense" && <DailyExpensePopup onClose={() => setActivePopup(null)} expenseCats={expenseCats} onCatsChange={setExpenseCats} />}
    </div>
  );
}

// ===================================================================
// HELPER FUNCTIONS
// ===================================================================

function getCategoryEmoji(category) {
  const emojiMap = {
    Tea: "🍵",
    Coffee: "☕",
    "Dairy Products": "🥛",
    Snacks: "🥪",
    "Evening Special": "🌙",
    "Fresh Juice": "🧃",
    "Cool Drinks": "🧊",
    "Ice Cream": "🍦",
    "Karupatti Ice Cream": "🍨",
    "Karupatti Snacks": "🥜",
    "Other Snacks": "🍿",
    "Biscuits & Cakes": "🍰",
    Parcel: "📦",
  };
  return emojiMap[category] || "🍽️";
}

/** Pastel, readable category tints. Saturated red is reserved for destructive actions only. */
const CAT_TINTS = [
  "bg-rose-50 border-rose-200", "bg-amber-50 border-amber-200", "bg-lime-50 border-lime-200",
  "bg-emerald-50 border-emerald-200", "bg-cyan-50 border-cyan-200", "bg-sky-50 border-sky-200",
  "bg-indigo-50 border-indigo-200", "bg-violet-50 border-violet-200", "bg-fuchsia-50 border-fuchsia-200",
  "bg-orange-50 border-orange-200", "bg-teal-50 border-teal-200", "bg-blue-50 border-blue-200",
  "bg-stone-50 border-stone-200",
];
const tintFor = (type) => CAT_TINTS[((Number(type) || 1) - 1) % CAT_TINTS.length];
/** Literal class names — Tailwind's JIT only sees strings written out in full. */
const CAT_BARS = [
  "bg-rose-300", "bg-amber-300", "bg-lime-300", "bg-emerald-300", "bg-cyan-300",
  "bg-sky-300", "bg-indigo-300", "bg-violet-300", "bg-fuchsia-300", "bg-orange-300",
  "bg-teal-300", "bg-blue-300", "bg-stone-300",
];
const barFor = (type) => CAT_BARS[((Number(type) || 1) - 1) % CAT_BARS.length];

// ===================================================================
// CATEGORY RAIL BUTTON — 56px tall, full label, live count
// ===================================================================
function RailButton({ active, onClick, emoji, label, count, highlight, hasSub, open }) {
  return (
    <button
      onClick={onClick}
      className={`w-full min-h-[56px] px-2.5 py-2 rounded-xl border-2 text-left transition flex items-center gap-2 ${
        active
          ? "bg-coffee text-white border-coffee shadow-sm"
          : highlight
          ? "bg-amber-50 border-amber-200 text-amber-900 hover:border-amber-400"
          : "bg-white border-gray-200 text-gray-700 hover:border-coffee/40 hover:bg-coffee/5"
      }`}
    >
      <span className="text-lg leading-none flex-shrink-0">{emoji}</span>
      <span className="flex-1 min-w-0">
        <span className="block text-[13px] font-bold leading-tight break-words">{label}</span>
        <span className={`block text-[11px] tnum ${active ? "text-white/70" : "text-gray-400"}`}>{count} items</span>
      </span>
      {hasSub && <span className={`text-[10px] flex-shrink-0 ${active ? "text-white/80" : "text-gray-400"}`}>{open ? "▼" : "▶"}</span>}
    </button>
  );
}

/** Brand inside an open category (rail sub-list) */
function SubButton({ active, onClick, label, count }) {
  return (
    <button
      onClick={onClick}
      className={`w-full min-h-[38px] px-2 py-1.5 rounded-lg border text-left transition flex items-center gap-1.5 ${
        active ? "bg-coffee text-white border-coffee" : "bg-white border-gray-200 text-gray-700 hover:border-coffee/40 hover:bg-coffee/5"
      }`}
    >
      <span className="flex-1 min-w-0 text-[12px] font-semibold leading-tight break-words">{label}</span>
      <span className={`text-[10px] tnum flex-shrink-0 ${active ? "text-white/70" : "text-gray-400"}`}>{count}</span>
    </button>
  );
}

/** Horizontal category chip — the rail's stand-in on tablets and phones */
function Chip({ active, onClick, label, count }) {
  return (
    <button
      onClick={onClick}
      className={`flex-shrink-0 h-11 px-3.5 rounded-xl border-2 text-sm font-bold whitespace-nowrap transition ${
        active ? "bg-coffee text-white border-coffee" : "bg-white text-gray-700 border-gray-200"
      }`}
    >
      {label} <span className={`tnum text-xs ${active ? "text-white/70" : "text-gray-400"}`}>{count}</span>
    </button>
  );
}

// ===================================================================
// PRODUCT TILE — one tap adds it. Label is primary, image is decoration.
// ===================================================================
/** Stock badge for a tile, or null when the product isn't stock-tracked. */
function tileStock(product) {
  if (!product?.trackStock) return null;
  const s = Number(product.stock) || 0;
  const limit = Number(product.lowStockAlert) > 0 ? Number(product.lowStockAlert) : 10;
  if (s <= 0) return { label: "Out of stock", out: true, tone: "bg-red-600 text-white" };
  if (s <= limit) return { label: `${s} left`, out: false, tone: "bg-orange-500 text-white" };
  return null;
}

function ProductCard({ product, onClick, isSelected, pinned, onTogglePin, inCart }) {
  // Old-style tile: square photo, name, price + category underneath
  const ref = useRef(null);
  useEffect(() => {
    if (isSelected && ref.current) ref.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [isSelected]);

  const img = imageSrc(product.imageUrl);
  const st = tileStock(product);

  return (
    <div ref={ref} className="relative h-full">
      <button
        onClick={onClick}
        className={`flex flex-col w-full h-full bg-white rounded-lg border overflow-hidden text-left transition hover:shadow-md ${
          isSelected ? "border-coffee ring-2 ring-coffee shadow-md" : "border-gray-200 hover:border-gray-300"
        } ${st?.out ? "opacity-55" : ""}`}
      >
        {/* Image — square */}
        <div className="relative w-full aspect-square bg-gray-100 overflow-hidden flex-shrink-0">
          {img ? (
            <img src={img} alt={product.name} className="w-full h-full object-cover" loading="lazy" />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-gray-300 text-2xl">☕</div>
          )}
          {st && (
            <span className={`absolute bottom-1 left-1 px-1.5 py-0.5 rounded text-[9px] font-extrabold tnum ${st.tone}`}>
              {st.label}
            </span>
          )}
          {inCart > 0 && (
            <span className="absolute top-1 left-1 min-w-[20px] h-5 px-1 flex items-center justify-center rounded-full bg-green-600 text-white text-[11px] font-extrabold tnum">
              {inCart}
            </span>
          )}
        </div>
        {/* Info */}
        <div className="flex flex-col flex-1 w-full p-1.5 sm:p-2">
          <p
            className="font-semibold text-[10px] sm:text-xs text-gray-900 leading-tight"
            style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", minHeight: "2.2em" }}
          >
            {product.name}
          </p>
          <div className="flex items-center justify-between mt-auto pt-1">
            <span className="text-[10px] sm:text-xs font-bold text-coffee tnum">₹{product.price}</span>
            <span className="text-[8px] sm:text-[9px] text-gray-400 truncate ml-1">{categoryMap[product.type] || ""}</span>
          </div>
        </div>
      </button>

      {/* Pin to Quick */}
      <button
        onClick={(e) => { e.stopPropagation(); onTogglePin(); }}
        className={`absolute top-1 right-1 w-7 h-7 flex items-center justify-center rounded-md transition ${
          pinned ? "bg-amber-400 text-white" : "bg-white/80 text-gray-300 hover:text-amber-500"
        }`}
        title={pinned ? "Unpin from Quick" : "Pin to Quick"}
      >
        <HiStar className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

/** List view — smaller rows, prices aligned. Better for long menus. */
function ProductRow({ product, onAdd, isSelected, pinned, onTogglePin, inCart }) {
  const ref = useRef(null);
  useEffect(() => {
    if (isSelected && ref.current) ref.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [isSelected]);

  return (
    <div ref={ref} className={`flex items-center gap-2 rounded-xl border-2 bg-white transition ${isSelected ? "ring-4 ring-coffee/30 border-coffee" : "border-gray-200"}`}>
      <button onClick={onAdd} className="pos-tile flex-1 min-w-0 h-[60px] px-3 flex items-center gap-3 text-left">
        <span className={`w-2.5 h-10 rounded-full flex-shrink-0 ${barFor(product.type)}`} />
        <span className="flex-1 min-w-0">
          <span className="block text-[15px] font-bold text-gray-900 truncate">{product.name}</span>
          <span className="block text-[12px] text-gray-400 truncate">{categoryMap[product.type] || ""}</span>
        </span>
        {(() => { const st = tileStock(product); return st ? (
          <span className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold tnum flex-shrink-0 ${st.tone}`}>{st.label}</span>
        ) : null; })()}
        {inCart > 0 && (
          <span className="min-w-[26px] h-[26px] px-1.5 flex items-center justify-center rounded-full bg-green-600 text-white text-xs font-extrabold tnum">{inCart}</span>
        )}
        <span className="text-[18px] font-extrabold text-coffee-dark tnum flex-shrink-0">₹{product.price}</span>
      </button>
      <button onClick={onTogglePin}
        className={`w-11 h-[60px] flex items-center justify-center flex-shrink-0 rounded-r-lg transition ${pinned ? "text-amber-500" : "text-gray-300 hover:text-amber-400"}`}
        title={pinned ? "Unpin from Quick" : "Pin to Quick"}>
        <HiStar className="w-5 h-5" />
      </button>
    </div>
  );
}

// ===================================================================
// CART — fixed header · scrolling lines · pinned totals + Pay
// The total and Pay button are visible at all times, at every size.
// ===================================================================
function BillArea({
  billItems, subtotal, discountAmount, cgst, sgst, roundOffDelta, grandTotal, totalQty,
  tableNo, orderType, setOrderType, customer, shopSettings,
  removeBillItem, updateBillItem, decrementLine, onEditLine,
  selectedBillIndex, billFocused, setSelectedBillIndex, setBillFocused,
  onPay, onDiscount, onTable, onCustomer, onClear,
  heldBills = [], onHoldBill, onResumeBill, onDeleteHeldBill, altHeld,
}) {

  return (
    <div className="flex flex-col h-full min-h-0">

      {/* ---- Table + customer: optional ---- */}
      <div className="flex-shrink-0 px-2 pt-2 flex gap-1.5">
        <button
          onClick={onTable}
          className={`flex-1 h-11 px-3 rounded-lg border-2 text-[13px] font-bold transition flex items-center justify-center gap-1.5 ${
            tableNo ? "bg-accent/25 border-accent text-coffee-dark" : "bg-white border-gray-200 text-gray-500 hover:border-gray-300"
          }`}
        >
          {tableNo ? `Table ${tableNo}` : "Table"}
          {altHeld && <span className="text-[10px] opacity-60">F11</span>}
        </button>
        <button
          onClick={onCustomer}
          className={`flex-1 h-11 px-3 rounded-lg border-2 text-[13px] font-bold transition flex items-center justify-center gap-1.5 truncate ${
            customer ? "bg-green-50 border-green-300 text-green-800" : "bg-white border-gray-200 text-gray-500 hover:border-gray-300"
          }`}
        >
          <HiUser className="w-4 h-4 flex-shrink-0" />
          <span className="truncate">{customer?.name || customer?.phone || "Customer"}</span>
        </button>
      </div>

      {/* ---- Held bills ---- */}
      {heldBills.length > 0 && (
        <div className="flex-shrink-0 px-2 pt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <span className="text-[11px] font-bold text-amber-600 uppercase flex-shrink-0">Held</span>
          {heldBills.map((held, i) => (
            <span key={held.id} className="flex-shrink-0 flex items-center rounded-lg bg-amber-50 border-2 border-amber-200 overflow-hidden">
              <button onClick={() => onResumeBill && onResumeBill(i)}
                className="h-9 px-2.5 text-[12px] font-bold text-amber-800 hover:bg-amber-100 transition tnum">
                #{i + 1} · {(held.items || []).length} items
              </button>
              <button onClick={() => onDeleteHeldBill && onDeleteHeldBill(i)}
                className="w-8 h-9 flex items-center justify-center text-amber-400 hover:text-red-500 hover:bg-red-50 transition">
                <HiX className="w-3.5 h-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* ---- Lines (the only scrolling part) ---- */}
      <div className="flex-1 overflow-y-auto min-h-0 p-2 space-y-1.5 mt-2">
        {billItems.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 text-gray-400">
            <HiShoppingCart className="w-10 h-10 mb-3 opacity-30" />
            <p className="text-base font-semibold text-gray-500">Cart is empty</p>
            <p className="text-sm mt-1">Tap an item, or type in search and press Enter</p>
          </div>
        ) : (
          billItems.map((item, idx) => (
            <div
              key={item.id}
              onClick={() => { setBillFocused(true); setSelectedBillIndex(idx); }}
              ref={(el) => { if (billFocused && selectedBillIndex === idx && el) el.scrollIntoView({ behavior: "smooth", block: "nearest" }); }}
              className={`rounded-xl border-2 transition ${
                billFocused && selectedBillIndex === idx
                  ? "bg-coffee/5 border-coffee ring-2 ring-coffee/20"
                  : "bg-white border-gray-200"
              }`}
            >
              <div className="flex items-start gap-2 p-2.5 pb-1.5">
                <div className="flex-1 min-w-0">
                  <p className="text-[15px] font-bold text-gray-900 leading-snug break-words hyphens-auto">
                    {item.name}
                    {item.variant && <span className="text-[13px] text-gray-500 font-medium ml-1">({item.variant})</span>}
                  </p>
                  <p className="text-[12px] text-gray-500 tnum mt-0.5">₹{item.unitPrice} each</p>
                  {item.notes && (
                    <p className="text-[12px] text-amber-700 italic mt-1 pl-2 border-l-2 border-amber-300 break-words">{item.notes}</p>
                  )}
                </div>
                <p className="text-[18px] font-extrabold text-coffee-dark tnum flex-shrink-0">₹{item.itemTotal.toFixed(0)}</p>
              </div>

              {/* 44px steppers, delete kept away from the rest */}
              <div className="flex items-center gap-1.5 px-2 pb-2">
                <button
                  onClick={(e) => { e.stopPropagation(); decrementLine(idx); }}
                  className="w-11 h-11 flex items-center justify-center rounded-lg bg-gray-100 hover:bg-gray-200 active:scale-95 transition text-gray-700 font-bold"
                  title="Decrease"
                >
                  <HiMinus className="w-5 h-5" />
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); onEditLine(idx); }}
                  className="w-14 h-11 flex items-center justify-center rounded-lg border-2 border-gray-200 bg-white text-[17px] font-extrabold text-gray-900 tnum hover:border-coffee transition"
                  title="Type a quantity"
                >
                  {item.qty}
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); updateBillItem(idx, { qty: item.qty + 1 }); }}
                  className="w-11 h-11 flex items-center justify-center rounded-lg bg-gray-100 hover:bg-gray-200 active:scale-95 transition text-gray-700 font-bold"
                  title="Increase"
                >
                  <HiPlus className="w-5 h-5" />
                </button>

                <button
                  onClick={(e) => { e.stopPropagation(); onEditLine(idx); }}
                  className="h-11 px-3 flex items-center gap-1.5 rounded-lg border-2 border-gray-200 bg-white text-[12px] font-bold text-gray-600 hover:border-coffee hover:text-coffee transition"
                  title="Note / quantity"
                >
                  <HiPencil className="w-3.5 h-3.5" /> Note
                </button>

                {/* Destructive action pushed to the far edge */}
                <button
                  onClick={(e) => { e.stopPropagation(); removeBillItem(idx); }}
                  className="w-11 h-11 ml-auto flex items-center justify-center rounded-lg text-red-500 hover:bg-red-50 active:scale-95 transition"
                  title="Remove (undo available)"
                >
                  <HiTrash className="w-5 h-5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* ---- Totals + Pay: pinned, never scrolls away ---- */}
      <div className="flex-shrink-0 border-t-2 border-gray-200 bg-gray-50">
        <div className="px-3 pt-2.5 pb-2 space-y-1">
          <Row label={`Subtotal (${totalQty} item${totalQty === 1 ? "" : "s"})`} value={`₹${subtotal.toFixed(2)}`} />
          {/* Always shown — cashiers get asked "did you apply my discount?" constantly */}
          <Row label="Discount" value={discountAmount > 0 ? `−₹${discountAmount.toFixed(2)}` : "₹0.00"} accent={discountAmount > 0 ? "text-green-600" : ""} />
          {shopSettings?.taxEnabled && !shopSettings?.inclusiveTax && (cgst > 0 || sgst > 0) && (
            <>
              <Row small label={`CGST @ ${shopSettings.cgstRate}%`} value={`₹${cgst.toFixed(2)}`} />
              <Row small label={`SGST @ ${shopSettings.sgstRate}%`} value={`₹${sgst.toFixed(2)}`} />
            </>
          )}
          {shopSettings?.taxEnabled && shopSettings?.inclusiveTax && subtotal > 0 && (
            <p className="text-[11px] text-gray-400 text-right">incl. CGST {shopSettings.cgstRate}% + SGST {shopSettings.sgstRate}%</p>
          )}
          {Math.abs(roundOffDelta) >= 0.005 && (
            <Row small label="Round off" value={`${roundOffDelta > 0 ? "+" : "−"}₹${Math.abs(roundOffDelta).toFixed(2)}`} />
          )}
          <div className="flex justify-between items-baseline border-t-2 border-gray-300 pt-2 mt-1.5">
            <span className="text-[15px] font-bold text-gray-700">Total</span>
            <span className="text-[30px] font-extrabold text-coffee-dark tnum leading-none">₹{grandTotal.toFixed(0)}</span>
          </div>
        </div>

        {/* Secondary actions — a full row away from Pay, with Clear kept last */}
        <div className="px-2 pb-2 grid grid-cols-3 gap-1.5">
          <SecondaryBtn onClick={onDiscount} label="Discount" hint={altHeld ? "F9" : null} />
          <SecondaryBtn onClick={onHoldBill} label="Hold" hint={altHeld ? "F5" : null} disabled={billItems.length === 0} />
          <SecondaryBtn onClick={onClear} label="Clear" danger disabled={billItems.length === 0} />
        </div>

        {/* Divider keeps Pay away from anything destructive */}
        <div className="h-px bg-gray-200 mx-2" />

        <div className="p-2 pt-2.5">
          <button
            onClick={onPay}
            disabled={billItems.length === 0}
            className="w-full h-16 rounded-xl bg-green-600 hover:bg-green-700 active:scale-[0.99] text-white font-extrabold text-xl transition disabled:bg-gray-300 disabled:cursor-not-allowed flex items-center justify-center gap-2.5"
          >
            <span>PAY</span>
            <span className="tnum">₹{grandTotal.toFixed(0)}</span>
            {altHeld && <span className="text-xs font-semibold opacity-75">F10</span>}
          </button>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, small, accent }) {
  return (
    <div className={`flex justify-between ${small ? "text-[12px] text-gray-500" : "text-[14px] text-gray-600"}`}>
      <span>{label}</span>
      <span className={`font-semibold tnum ${accent || (small ? "" : "text-gray-800")}`}>{value}</span>
    </div>
  );
}

function SecondaryBtn({ onClick, label, hint, danger, disabled }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`h-11 rounded-lg border-2 text-[13px] font-bold transition flex items-center justify-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed ${
        danger
          ? "border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300"
          : "border-gray-200 bg-white text-gray-700 hover:border-coffee hover:text-coffee"
      }`}
    >
      {label}
      {hint && <span className="text-[10px] opacity-60">{hint}</span>}
    </button>
  );
}
// ORDER COMPLETE POPUP — full keyboard: P=Print, W=WhatsApp, Enter/Space=New Order

function OrderCompletePopup({ receiptData, onNewOrder, onPrint }) {
  const popupRef = useRef(null);

  // Focus popup on mount for keyboard
  useEffect(() => {
    popupRef.current?.focus();
  }, []);

  // Keyboard handler
  const handleKey = (e) => {
    if (e.key === "p" || e.key === "P") { e.preventDefault(); onPrint(); return; }
    if (e.key === "w" || e.key === "W") {
      e.preventDefault();
      const msg = encodeURIComponent(`Receipt from Karupatti Coffee\nBill: ${receiptData?.billNo}\nTotal: ₹${receiptData?.grandTotal?.toFixed(0)}\nView: ${window.location.origin}/receipt/${receiptData?.id}`);
      window.open(`https://wa.me/?text=${msg}`, "_blank");
      return;
    }
    if (e.key === "Enter" || e.key === " " || e.key === "Escape") { e.preventDefault(); onNewOrder(); return; }
  };

  const items = receiptData?.items || [];

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3 sm:p-4" onKeyDown={handleKey} tabIndex={-1} ref={popupRef}>
      <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
        {/* Success header */}
        <div className="bg-green-500 text-white px-5 py-4 text-center">
          <HiCheckCircle className="w-12 h-12 mx-auto mb-1" />
          <h2 className="text-xl font-bold">Order Placed!</h2>
        </div>

        {/* Order info */}
        <div className="px-5 py-3 border-b border-gray-100">
          <div className="flex justify-between items-center">
            <div>
              <p className="text-xs text-gray-500">Bill Number</p>
              <p className="font-bold text-base text-gray-900 font-mono">{receiptData?.billNo || "—"}</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-gray-500">Bill No</p>
              <p className="font-semibold text-sm text-gray-700 font-mono">{receiptData?.billNo || receiptData?.invoiceNumber || "—"}</p>
            </div>
          </div>
          <div className="flex justify-between mt-2 text-xs text-gray-500">
            <span>{receiptData?.date} {receiptData?.time}</span>
            <span className="uppercase font-semibold">{receiptData?.payment}</span>
          </div>
        </div>

        {/* Items */}
        <div className="px-5 py-3 max-h-[200px] overflow-y-auto">
          {items.map((item, i) => (
            <div key={i} className="flex justify-between py-1 text-sm border-b border-gray-50 last:border-0">
              <span className="text-gray-700">{item.name} <span className="text-gray-400">×{item.amount || item.qty || 1}</span></span>
              <span className="font-semibold text-gray-900">₹{(item.price * (item.amount || item.qty || 1)).toFixed(0)}</span>
            </div>
          ))}
        </div>

        {/* Total */}
        <div className="px-5 py-3 bg-gray-50 border-t border-gray-200">
          {receiptData?.discount > 0 && (
            <div className="flex justify-between text-sm text-green-600 mb-1">
              <span>Discount</span><span>-₹{receiptData.discount.toFixed(0)}</span>
            </div>
          )}
          <div className="flex justify-between text-lg font-bold">
            <span>Grand Total</span>
            <span className="text-coffee">₹{receiptData?.grandTotal?.toFixed(0)}</span>
          </div>
        </div>

        {/* Buttons */}
        <div className="px-5 py-4 flex gap-2">
          <button onClick={onPrint}
            className="flex-1 py-2.5 border-2 border-coffee text-coffee font-bold rounded-xl hover:bg-coffee/10 transition flex items-center justify-center gap-1.5 text-sm">
            <HiPrinter className="w-4 h-4" /> [P] Print
          </button>
          <button onClick={() => {
            const msg = encodeURIComponent(`Receipt from Karupatti Coffee\nBill: ${receiptData?.billNo}\nTotal: ₹${receiptData?.grandTotal?.toFixed(0)}\nView: ${window.location.origin}/receipt/${receiptData?.id}`);
            window.open(`https://wa.me/?text=${msg}`, "_blank");
          }}
            className="flex-1 py-2.5 border-2 border-green-500 text-green-600 font-bold rounded-xl hover:bg-green-50 transition flex items-center justify-center gap-1.5 text-sm">
            <HiShare className="w-4 h-4" /> [W] Share
          </button>
          <button onClick={onNewOrder}
            className="flex-1 py-2.5 bg-coffee text-white font-bold rounded-xl hover:bg-coffee-dark transition text-sm">
            [Enter] New
          </button>
        </div>

        {/* Keyboard hint */}
        <div className="px-5 pb-3 text-center">
          <p className="text-[9px] text-gray-400">P=Print | W=WhatsApp | Enter=New Order</p>
        </div>
      </div>
    </div>
  );
}

// TABLE POPUP

function TablePopup({ tables, tableNo, setTableNo, onClose }) {
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end lg:items-center justify-center p-4 lg:p-0" data-popup="table" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }} tabIndex={-1} ref={(el) => el?.focus()}>
      <div className="bg-white rounded-t-2xl lg:rounded-2xl p-6 w-full lg:max-w-[500px]" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-2xl font-bold">Select Table</h2>
          <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg">
            <HiX className="w-6 h-6" />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-3 mb-6">
          {tables.map((table) => (
            <button
              key={table._id}
              onClick={() => {
                setTableNo(table.tableNumber);
                onClose();
              }}
              className={`p-4 rounded-lg font-bold transition ${
                tableNo === String(table.tableNumber)
                  ? "bg-coffee text-white"
                  : "bg-gray-100 text-gray-900 hover:bg-gray-200"
              }`}
            >
              {table.tableNumber}
            </button>
          ))}
        </div>

        <button
          onClick={onClose}
          className="w-full py-3 bg-gray-200 text-gray-900 font-bold rounded-lg hover:bg-gray-300 transition"
        >
          Close
        </button>
      </div>
    </div>
  );
}

// CUSTOMER POPUP

function CustomerPopup({ customer, setCustomer, onClose }) {
  const [phone, setPhone] = useState("");

  const handleSearch = async () => {
    if (!phone) return;
    try {
      const result = await customersAPI.search({ phone });
      if (result.length > 0) {
        setCustomer(result[0]);
      }
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end lg:items-center justify-center p-4 lg:p-0" data-popup="customer" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }} tabIndex={-1} ref={(el) => el?.focus()}>
      <div className="bg-white rounded-t-2xl lg:rounded-2xl p-6 w-full lg:max-w-[500px]" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-2xl font-bold">Customer</h2>
          <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg">
            <HiX className="w-6 h-6" />
          </button>
        </div>

        {customer ? (
          <div className="mb-6 p-4 bg-gray-50 rounded-lg">
            <p className="font-semibold">{customer.name}</p>
            <p className="text-sm text-gray-600">{customer.phone}</p>
          </div>
        ) : (
          <div className="mb-6 space-y-3">
            <input
              type="text"
              placeholder="Phone number"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleSearch(); } }}
              className="w-full p-2.5 border border-gray-300 rounded-lg"
              autoFocus
            />
            <button
              onClick={handleSearch}
              className="w-full py-2.5 bg-coffee text-white font-bold rounded-lg hover:bg-coffee-dark transition"
            >
              Search Customer
            </button>
          </div>
        )}

        <button
          onClick={onClose}
          className="w-full py-3 bg-gray-200 text-gray-900 font-bold rounded-lg hover:bg-gray-300 transition"
        >
          Close
        </button>
      </div>
    </div>
  );
}

// DISCOUNT POPUP

function DiscountPopup({
  discountAmount,
  setDiscountAmount,
  discountCode,
  setDiscountCode,
  subtotal,
  onClose,
}) {
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end lg:items-center justify-center p-4 lg:p-0" data-popup="discount" onKeyDown={(e) => { if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); onClose(); } }} tabIndex={-1} ref={(el) => el?.focus()}>
      <div className="bg-white rounded-t-2xl lg:rounded-2xl p-6 w-full lg:max-w-[500px]" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-2xl font-bold">Discount</h2>
          <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg">
            <HiX className="w-6 h-6" />
          </button>
        </div>

        <div className="space-y-4 mb-6">
          <div>
            <label className="block text-sm font-semibold mb-2">
              Discount Code:
            </label>
            <input
              type="text"
              value={discountCode}
              onChange={(e) => setDiscountCode(e.target.value)}
              placeholder="Enter code"
              className="w-full p-2.5 border border-gray-300 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold mb-2">
              Discount Amount (₹):
            </label>
            <input
              type="number"
              value={discountAmount}
              onChange={(e) =>
                setDiscountAmount(Math.min(subtotal, parseFloat(e.target.value) || 0))
              }
              max={subtotal}
              className="w-full p-2.5 border border-gray-300 rounded-lg"
            />
          </div>

          <div className="flex gap-2">
            {[10, 50, 100, 200].map((amt) => (
              <button
                key={amt}
                onClick={() =>
                  setDiscountAmount(Math.min(subtotal, discountAmount + amt))
                }
                className="flex-1 py-2 bg-gray-100 text-gray-900 font-bold rounded-lg hover:bg-gray-200 transition text-sm"
              >
                +₹{amt}
              </button>
            ))}
          </div>
        </div>

        <button
          onClick={onClose}
          className="w-full py-3 bg-coffee text-white font-bold rounded-lg hover:bg-coffee-dark transition"
        >
          Apply Discount
        </button>
      </div>
    </div>
  );
}

// HELD ORDERS POPUP

function HeldOrdersPopup({ onClose }) {
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end lg:items-center justify-center p-4 lg:p-0" data-popup="held" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }} tabIndex={-1} ref={(el) => el?.focus()}>
      <div className="bg-white rounded-t-2xl lg:rounded-2xl p-6 w-full lg:max-w-[500px]" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-2xl font-bold">Held Orders</h2>
          <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg">
            <HiX className="w-6 h-6" />
          </button>
        </div>

        <div className="text-center py-8 text-gray-400">
          <p className="text-sm">No held orders</p>
        </div>

        <button
          onClick={onClose}
          className="w-full py-3 bg-gray-200 text-gray-900 font-bold rounded-lg hover:bg-gray-300 transition"
        >
          Close
        </button>
      </div>
    </div>
  );
}

// SHIFT POPUP

function ShiftPopup({ shift, onClose }) {
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end lg:items-center justify-center p-4 lg:p-0" data-popup="shift" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }} tabIndex={-1} ref={(el) => el?.focus()}>
      <div className="bg-white rounded-t-2xl lg:rounded-2xl p-6 w-full lg:max-w-[500px]" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-2xl font-bold">Shift Info</h2>
          <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg">
            <HiX className="w-6 h-6" />
          </button>
        </div>

        {shift ? (
          <div className="p-4 bg-gray-50 rounded-lg mb-6">
            <p className="text-sm text-gray-600">
              <span className="font-semibold">Started:</span>{" "}
              {new Date(shift.startTime).toLocaleString()}
            </p>
            <p className="text-sm text-gray-600 mt-2">
              <span className="font-semibold">Status:</span> Active
            </p>
          </div>
        ) : (
          <div className="text-center py-8 text-gray-400">
            <p className="text-sm">No active shift</p>
          </div>
        )}

        <button
          onClick={onClose}
          className="w-full py-3 bg-gray-200 text-gray-900 font-bold rounded-lg hover:bg-gray-300 transition"
        >
          Close
        </button>
      </div>
    </div>
  );
}

// ===================================================================
// PAYMENT — quick tender, accumulating denominations, and the change
// due rendered as the largest number on the screen.
// ===================================================================
const PAY_MODES = [
  { id: "cash", label: "Cash", icon: HiCash },
  { id: "upi", label: "UPI", icon: HiDeviceMobile },
  { id: "card", label: "Card", icon: HiCreditCard },
  { id: "due", label: "Due", icon: HiClock },
];

function PaymentPopup({
  billItems, grandTotal, subtotal, discountAmount,
  radioChecked, setRadioChecked, cashReceived, setCashReceived,
  onClose, onPay, saving, orderError, orderType, tableNo,
}) {
  const cashInputRef = useRef(null);
  const popupRef = useRef(null);

  useEffect(() => {
    setCashReceived(String(Math.ceil(grandTotal)));
    const timer = setTimeout(() => {
      if (cashInputRef.current) { cashInputRef.current.focus(); cashInputRef.current.select(); }
    }, 80);
    return () => clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const timer = setTimeout(() => {
      if (radioChecked === "cash" && cashInputRef.current) {
        cashInputRef.current.focus(); cashInputRef.current.select();
      } else if (popupRef.current) {
        popupRef.current.focus();
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [radioChecked]);

  const received = parseFloat(cashReceived || 0) || 0;
  const change = Math.max(0, received - grandTotal);
  const isShort = radioChecked === "cash" && received < grandTotal;
  const canPay = !saving && !isShort;

  /** Contextual quick-tender: only amounts at or above what's due — one touch each. */
  const quickTenders = useMemo(() => {
    const due = Math.ceil(grandTotal);
    const set = [due];
    const roundTo = (n, step) => Math.ceil(n / step) * step;
    [50, 100, 500, 2000].forEach((step) => {
      const v = roundTo(due, step);
      if (v > due && !set.includes(v)) set.push(v);
    });
    return set.slice(0, 4);
  }, [grandTotal]);

  const getChangeBreakdown = (amt) => {
    if (amt <= 0) return [];
    const denoms = [500, 200, 100, 50, 20, 10, 5, 2, 1];
    const result = [];
    let remaining = Math.round(amt);
    for (const d of denoms) {
      if (remaining >= d) {
        const count = Math.floor(remaining / d);
        result.push({ denom: d, count });
        remaining -= count * d;
      }
    }
    return result;
  };
  const changeBreakdown = getChangeBreakdown(change);

  const appendDigit = (d) => setCashReceived((v) => (v === "0" || v === "" ? String(d) : String(v) + d));
  const backspace = () => setCashReceived((v) => String(v).slice(0, -1));

  const handlePopupKeyDown = (e) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
    // Alt+1..4 selects a payment mode (Lightspeed convention)
    if (e.altKey && e.key >= "1" && e.key <= "4") {
      e.preventDefault();
      setRadioChecked(PAY_MODES[parseInt(e.key, 10) - 1].id);
      return;
    }
    if (e.target.tagName !== "INPUT") {
      if (e.key === "1") { e.preventDefault(); setRadioChecked("cash"); return; }
      if (e.key === "2") { e.preventDefault(); setRadioChecked("upi"); return; }
      if (e.key === "3") { e.preventDefault(); setRadioChecked("card"); return; }
      if (e.key === "4") { e.preventDefault(); setRadioChecked("due"); return; }
      if (e.key === "Enter") { e.preventDefault(); if (canPay) onPay(); return; }
    }
    // numpad + tenders the exact amount — the cross-vendor convention
    if (e.key === "+") { e.preventDefault(); setCashReceived(String(Math.ceil(grandTotal))); return; }
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center sm:p-4"
      onKeyDown={handlePopupKeyDown}
      data-popup="payment"
      tabIndex={-1}
      ref={popupRef}
    >
      <div
        className="bg-gray-50 w-full sm:w-[560px] rounded-t-2xl sm:rounded-2xl max-h-[96dvh] sm:max-h-[92vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex-shrink-0 bg-coffee-dark text-cream px-4 py-3 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold leading-tight">Payment</h2>
            <p className="text-[12px] opacity-70 leading-tight">
              {tableNo ? `Table ${tableNo} · ` : ""}{billItems.length} item{billItems.length === 1 ? "" : "s"}
            </p>
          </div>
          <div className="text-right">
            <p className="text-[11px] opacity-70 leading-tight">Amount due</p>
            <p className="text-3xl font-extrabold tnum leading-none">₹{grandTotal.toFixed(0)}</p>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-3 min-h-0">
          {/* Payment modes — one-tap tiles with icon AND label */}
          <div className="grid grid-cols-4 gap-2">
            {PAY_MODES.map((m, i) => (
              <button
                key={m.id}
                onClick={() => setRadioChecked(m.id)}
                className={`h-[72px] rounded-xl border-2 transition flex flex-col items-center justify-center gap-1 font-bold ${
                  radioChecked === m.id
                    ? "border-coffee bg-coffee text-white shadow-sm"
                    : "border-gray-200 bg-white text-gray-600 hover:border-coffee/50"
                }`}
              >
                <m.icon className="w-6 h-6" />
                <span className="text-[13px]">{m.label}</span>
                <span className={`text-[10px] ${radioChecked === m.id ? "text-white/60" : "text-gray-400"}`}>{i + 1}</span>
              </button>
            ))}
          </div>

          {radioChecked === "cash" ? (
            <>
              {/* Tendered */}
              <div className="bg-white rounded-xl border-2 border-gray-200 p-3">
                <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wide mb-1.5">Cash received</label>
                <div className="flex gap-2">
                  <input
                    ref={cashInputRef}
                    type="text"
                    inputMode="numeric"
                    value={cashReceived}
                    onChange={(e) => setCashReceived(e.target.value.replace(/[^0-9.]/g, ""))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (canPay) onPay(); }
                      if (e.key === "ArrowUp" || e.key === "ArrowDown") e.preventDefault();
                    }}
                    className="flex-1 h-14 px-3 border-2 border-gray-300 rounded-xl text-3xl font-extrabold text-center tnum focus:ring-2 focus:ring-coffee/30 focus:border-coffee outline-none"
                  />
                  <button onClick={() => setCashReceived("")}
                    className="w-14 h-14 rounded-xl border-2 border-gray-200 bg-white text-gray-500 font-bold hover:bg-gray-50 transition">
                    C
                  </button>
                </div>

                {/* Quick tender — only amounts ≥ what's due, so every one is a single touch */}
                <div className="grid grid-cols-4 gap-1.5 mt-2.5">
                  {quickTenders.map((amt, i) => (
                    <button
                      key={amt}
                      onClick={() => setCashReceived(String(amt))}
                      className={`h-12 rounded-lg border-2 text-[14px] font-extrabold tnum transition ${
                        i === 0
                          ? "border-coffee bg-coffee/10 text-coffee-dark"
                          : "border-gray-200 bg-white text-gray-700 hover:border-coffee/50"
                      }`}
                    >
                      ₹{amt}
                      {i === 0 && <span className="block text-[9px] font-bold text-coffee/70 leading-none -mt-0.5">EXACT</span>}
                    </button>
                  ))}
                </div>

                {/* Notes handed over — taps accumulate, so multi-note tenders work */}
                <div className="grid grid-cols-6 gap-1.5 mt-1.5">
                  {[10, 20, 50, 100, 200, 500].map((amt) => (
                    <button
                      key={amt}
                      onClick={() => setCashReceived(String((parseFloat(cashReceived) || 0) + amt))}
                      className="h-11 rounded-lg border-2 border-gray-200 bg-white text-[12px] font-bold text-gray-600 tnum hover:bg-gray-50 transition"
                    >
                      +{amt}
                    </button>
                  ))}
                </div>
              </div>

              {/* Change due — deliberately the biggest thing on the screen */}
              <div className={`rounded-xl p-3 border-2 ${isShort ? "bg-red-50 border-red-300" : change > 0 ? "bg-green-50 border-green-300" : "bg-white border-gray-200"}`}>
                <div className="flex items-end justify-between">
                  <div>
                    <p className={`text-[12px] font-bold uppercase tracking-wide ${isShort ? "text-red-600" : "text-gray-500"}`}>
                      {isShort ? "Short by" : "Change to return"}
                    </p>
                    <p className="text-[12px] text-gray-500 tnum mt-0.5">
                      Received ₹{received.toFixed(0)} · Bill ₹{grandTotal.toFixed(0)}
                    </p>
                  </div>
                  <p className={`text-[44px] font-extrabold tnum leading-none ${isShort ? "text-red-600" : change > 0 ? "text-green-700" : "text-gray-400"}`}>
                    ₹{isShort ? (grandTotal - received).toFixed(0) : change.toFixed(0)}
                  </p>
                </div>
                {change > 0 && changeBreakdown.length > 0 && (
                  <p className="text-[12px] text-gray-500 mt-2 pt-2 border-t border-black/5 tnum">
                    {changeBreakdown.map((d) => `₹${d.denom}×${d.count}`).join("  +  ")}
                  </p>
                )}
              </div>

              {/* Keypad for arbitrary amounts */}
              <div className="grid grid-cols-3 gap-1.5">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                  <button key={d} onClick={() => appendDigit(d)}
                    className="h-12 rounded-lg bg-white border-2 border-gray-200 text-xl font-bold text-gray-800 tnum hover:bg-gray-50 active:scale-95 transition">
                    {d}
                  </button>
                ))}
                <button onClick={() => appendDigit(0)}
                  className="h-12 rounded-lg bg-white border-2 border-gray-200 text-xl font-bold text-gray-800 tnum hover:bg-gray-50 active:scale-95 transition">0</button>
                <button onClick={() => appendDigit("00")}
                  className="h-12 rounded-lg bg-white border-2 border-gray-200 text-xl font-bold text-gray-800 tnum hover:bg-gray-50 active:scale-95 transition">00</button>
                <button onClick={backspace}
                  className="h-12 rounded-lg bg-white border-2 border-gray-200 text-base font-bold text-gray-600 hover:bg-gray-50 active:scale-95 transition">⌫</button>
              </div>
            </>
          ) : (
            <div className="bg-white rounded-xl border-2 border-gray-200 p-6 text-center">
              <p className="text-[13px] text-gray-500 mb-1">Collect via</p>
              <p className="text-2xl font-extrabold text-coffee-dark uppercase mb-3">{radioChecked}</p>
              <p className="text-[44px] font-extrabold text-coffee-dark tnum leading-none">₹{grandTotal.toFixed(0)}</p>
              <p className="text-[12px] text-gray-400 mt-3">Press Enter to confirm</p>
            </div>
          )}

          {orderError && (
            <div className="flex items-start gap-2 bg-red-50 border-2 border-red-200 rounded-xl p-3">
              <HiExclamationCircle className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
              <p className="text-[13px] text-red-700 font-semibold">{orderError}</p>
            </div>
          )}
        </div>

        {/* Footer — Pay is disabled and spinner-swapped on first click */}
        <div className="flex-shrink-0 border-t-2 border-gray-200 bg-white p-2.5 flex gap-2">
          <button onClick={onClose} disabled={saving}
            className="w-[120px] h-14 rounded-xl border-2 border-gray-200 text-gray-700 font-bold hover:bg-gray-50 transition disabled:opacity-40">
            Cancel
          </button>
          <button
            onClick={onPay}
            disabled={!canPay}
            className="flex-1 h-14 rounded-xl bg-green-600 hover:bg-green-700 text-white font-extrabold text-lg transition disabled:bg-gray-300 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {saving ? (
              <><span className="w-5 h-5 border-2 border-white/40 border-t-white rounded-full animate-spin" /> Processing…</>
            ) : isShort ? (
              "Amount short"
            ) : (
              <>Complete · <span className="tnum">₹{grandTotal.toFixed(0)}</span></>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

// ===================================================================
// LINE EDITOR — quantity, note and preset notes for one cart line
// ===================================================================
const QUICK_NOTES = ["No sugar", "Less sugar", "Extra sugar", "Extra hot", "Less milk", "Strong", "Parcel", "No ice"];

function LineEditorPopup({ item, onClose, onSave, onRemove }) {
  const [qty, setQty] = useState(item.qty);
  const [notes, setNotes] = useState(item.notes || "");
  const inputRef = useRef(null);

  useEffect(() => {
    const t = setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 60);
    return () => clearTimeout(t);
  }, []);

  const commit = () => onSave({ qty: Math.max(1, parseInt(qty, 10) || 1), notes: notes.trim() });

  return (
    <div className="fixed inset-0 bg-black/60 z-[65] flex items-end sm:items-center justify-center sm:p-4" onClick={onClose} data-popup="line">
      <div className="bg-white w-full sm:w-[440px] rounded-t-2xl sm:rounded-2xl p-4 shadow-2xl max-h-[92dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between mb-4">
          <div className="min-w-0">
            <p className="text-lg font-bold text-gray-900 break-words">{item.name}</p>
            <p className="text-[13px] text-gray-500 tnum">₹{item.unitPrice} each</p>
          </div>
          <button onClick={onClose} className="w-10 h-10 flex items-center justify-center rounded-lg hover:bg-gray-100 flex-shrink-0">
            <HiX className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wide mb-2">Quantity</label>
        <div className="flex items-center gap-2 mb-2">
          <button onClick={() => setQty((q) => Math.max(1, (parseInt(q, 10) || 1) - 1))}
            className="w-14 h-14 rounded-xl bg-gray-100 hover:bg-gray-200 text-2xl font-bold text-gray-700 active:scale-95 transition">−</button>
          <input
            ref={inputRef}
            type="text"
            inputMode="numeric"
            value={qty}
            onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, ""))}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
            className="flex-1 h-14 text-center text-3xl font-extrabold tnum border-2 border-gray-300 rounded-xl focus:border-coffee focus:ring-2 focus:ring-coffee/25 outline-none"
          />
          <button onClick={() => setQty((q) => (parseInt(q, 10) || 0) + 1)}
            className="w-14 h-14 rounded-xl bg-gray-100 hover:bg-gray-200 text-2xl font-bold text-gray-700 active:scale-95 transition">+</button>
        </div>
        <div className="grid grid-cols-5 gap-1.5 mb-4">
          {[1, 2, 3, 5, 10].map((n) => (
            <button key={n} onClick={() => setQty(n)}
              className="h-11 rounded-lg border-2 border-gray-200 bg-white text-[15px] font-bold text-gray-700 tnum hover:border-coffee transition">{n}</button>
          ))}
        </div>

        <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wide mb-2">Note (prints on KOT)</label>
        <div className="flex flex-wrap gap-1.5 mb-2">
          {QUICK_NOTES.map((n) => (
            <button key={n}
              onClick={() => setNotes((prev) => (prev.split(", ").filter(Boolean).includes(n) ? prev.split(", ").filter((x) => x && x !== n).join(", ") : [...prev.split(", ").filter(Boolean), n].join(", ")))}
              className={`h-10 px-3 rounded-lg border-2 text-[13px] font-semibold transition ${
                notes.split(", ").includes(n) ? "border-coffee bg-coffee/10 text-coffee-dark" : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
              }`}
            >
              {n}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
          placeholder="Anything else…"
          className="w-full h-12 px-3 border-2 border-gray-200 rounded-xl text-[15px] focus:border-coffee focus:ring-2 focus:ring-coffee/25 outline-none mb-4"
        />

        <div className="flex items-center justify-between mb-3 px-1">
          <span className="text-[14px] text-gray-500">Line total</span>
          <span className="text-2xl font-extrabold text-coffee-dark tnum">
            ₹{(item.unitPrice * (parseInt(qty, 10) || 1)).toFixed(0)}
          </span>
        </div>

        <div className="flex gap-2">
          <button onClick={onRemove}
            className="w-14 h-14 rounded-xl border-2 border-red-200 text-red-500 hover:bg-red-50 transition flex items-center justify-center">
            <HiTrash className="w-5 h-5" />
          </button>
          <button onClick={commit}
            className="flex-1 h-14 rounded-xl bg-coffee hover:bg-coffee-dark text-white font-extrabold text-lg transition">
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

// ===================================================================
// SHORTCUT OVERLAY (F1) — teaches the keyboard path without training
// ===================================================================
const SHORTCUT_GROUPS = [
  {
    title: "Adding items",
    keys: [
      ["/", "Jump to search"],
      ["Enter", "Add the first search result"],
      ["3 tea", "Add 3 of the matching item"],
      ["↑ ↓ ← →", "Move through the item grid"],
      ["Esc", "Clear search"],
    ],
  },
  {
    title: "Editing the bill",
    keys: [
      ["Tab", "Move between items and bill"],
      ["+ / −", "Change quantity of selected line"],
      ["Q or N", "Quantity / note on selected line"],
      ["Del", "Remove selected line"],
      ["Ctrl+Z", "Undo last change"],
    ],
  },
  {
    title: "Order actions",
    keys: [
      ["F5 / Alt+H", "Hold this bill"],
      ["F6", "Held bills"],
      ["F3 / Alt+C", "Customer"],
      ["F9", "Discount"],
      ["F11", "Table"],
    ],
  },
  {
    title: "Payment",
    keys: [
      ["F10 / Alt+P", "Open payment"],
      ["1 2 3 4", "Cash / UPI / Card / Due"],
      ["+", "Tender exact amount"],
      ["Enter", "Complete payment"],
      ["Esc", "Cancel"],
    ],
  },
];

function ShortcutsPopup({ onClose }) {
  return (
    <div className="fixed inset-0 bg-black/60 z-[70] flex items-center justify-center p-4" onClick={onClose} data-popup="shortcuts">
      <div className="bg-white rounded-2xl w-full max-w-[720px] max-h-[88vh] overflow-y-auto p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-bold text-gray-900">Keyboard shortcuts</h2>
            <p className="text-[13px] text-gray-500">Hold <kbd className="px-1.5 py-0.5 bg-gray-100 rounded border border-gray-300 text-[11px] font-bold">Alt</kbd> anywhere to see hints on the buttons.</p>
          </div>
          <button onClick={onClose} className="w-10 h-10 flex items-center justify-center rounded-lg hover:bg-gray-100">
            <HiX className="w-5 h-5 text-gray-400" />
          </button>
        </div>
        <div className="grid sm:grid-cols-2 gap-5">
          {SHORTCUT_GROUPS.map((g) => (
            <div key={g.title}>
              <h3 className="text-[12px] font-bold text-coffee uppercase tracking-wide mb-2">{g.title}</h3>
              <div className="space-y-1.5">
                {g.keys.map(([k, d]) => (
                  <div key={k} className="flex items-center gap-3 text-[14px]">
                    <kbd className="min-w-[78px] px-2 py-1 bg-gray-100 border border-gray-300 rounded text-[12px] font-bold text-gray-700 text-center">{k}</kbd>
                    <span className="text-gray-600">{d}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <button onClick={onClose} className="w-full h-12 mt-5 rounded-xl bg-coffee text-white font-bold hover:bg-coffee-dark transition">
          Close
        </button>
      </div>
    </div>
  );
}

// SETTINGS POPUP
function SettingsPopup({ onClose, onSave }) {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    settingsAPI.get().then((s) => { setSettings(s); setLoading(false); }).catch(() => setLoading(false));
  }, []);

  const save = async () => {
    setSaving(true); setMsg("");
    try {
      await settingsAPI.update(settings);
      if (onSave) onSave(settings); // Update POS bill immediately
      setMsg("Saved!"); setTimeout(() => setMsg(""), 2000);
    } catch { setMsg("Failed"); }
    finally { setSaving(false); }
  };

  const handleChange = (field, value) => setSettings((s) => ({ ...s, [field]: value }));
  const inputCls = "w-full border border-gray-200 px-3 py-2 h-9 rounded-lg text-sm focus:ring-2 focus:ring-coffee outline-none";

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-3" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <div className="bg-white rounded-2xl w-full max-w-lg max-h-[85vh] overflow-y-auto shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b border-gray-200 px-5 py-3 flex justify-between items-center z-10">
          <h2 className="text-lg font-bold">Settings</h2>
          <div className="flex items-center gap-2">
            {msg && <span className={`text-xs font-semibold ${msg === "Saved!" ? "text-green-600" : "text-red-500"}`}>{msg}</span>}
            <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg"><HiX className="w-5 h-5" /></button>
          </div>
        </div>

        {loading || !settings ? (
          <div className="flex items-center justify-center py-16"><div className="w-8 h-8 border-4 border-coffee border-t-transparent rounded-full animate-spin" /></div>
        ) : (
          <div className="p-5 space-y-5">
            {/* Shop Info */}
            <div>
              <h3 className="text-xs font-bold text-gray-500 uppercase mb-2">Shop Info (Bill Header)</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="sm:col-span-2"><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Shop Name</label><input value={settings.shopName || ""} onChange={(e) => handleChange("shopName", e.target.value)} className={inputCls} placeholder="NELLAI KARUPATTI COFFEE" /></div>
                <div className="sm:col-span-2"><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Tagline (optional)</label><input value={settings.shopTagline || ""} onChange={(e) => handleChange("shopTagline", e.target.value)} className={inputCls} placeholder="e.g. Since 2020" /></div>
                <div className="sm:col-span-2"><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Address Line 1</label><input value={settings.shopAddress || ""} onChange={(e) => handleChange("shopAddress", e.target.value)} className={inputCls} placeholder="Street, Area" /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">City / State</label><input value={settings.shopCity || ""} onChange={(e) => handleChange("shopCity", e.target.value)} className={inputCls} placeholder="Tamil Nadu" /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Phone</label><input value={settings.shopPhone || ""} onChange={(e) => handleChange("shopPhone", e.target.value)} className={inputCls} placeholder="9876543210" /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">GSTIN</label><input value={settings.gstNumber || ""} onChange={(e) => handleChange("gstNumber", e.target.value)} className={inputCls} placeholder="33XXXXX" /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">FSSAI</label><input value={settings.fssaiNumber || ""} onChange={(e) => handleChange("fssaiNumber", e.target.value)} className={inputCls} placeholder="FSSAI number" /></div>
              </div>
            </div>

            {/* Tax */}
            <div>
              <h3 className="text-xs font-bold text-gray-500 uppercase mb-2">Tax Settings</h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">CGST %</label><input type="number" value={settings.cgstRate || 0} onChange={(e) => handleChange("cgstRate", Number(e.target.value))} className={inputCls} /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">SGST %</label><input type="number" value={settings.sgstRate || 0} onChange={(e) => handleChange("sgstRate", Number(e.target.value))} className={inputCls} /></div>
                <label className="flex items-center gap-2 pt-4"><input type="checkbox" checked={settings.taxEnabled || false} onChange={(e) => handleChange("taxEnabled", e.target.checked)} className="w-4 h-4" /><span className="text-xs">Tax On</span></label>
                <label className="flex items-center gap-2 pt-4"><input type="checkbox" checked={settings.inclusiveTax || false} onChange={(e) => handleChange("inclusiveTax", e.target.checked)} className="w-4 h-4" /><span className="text-xs">Inclusive</span></label>
              </div>
            </div>

            {/* Receipt */}
            <div>
              <h3 className="text-xs font-bold text-gray-500 uppercase mb-2">Receipt</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Invoice Prefix</label><input value={settings.invoicePrefix || ""} onChange={(e) => handleChange("invoicePrefix", e.target.value)} className={inputCls} /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Footer Text</label><input value={settings.receiptFooter || ""} onChange={(e) => handleChange("receiptFooter", e.target.value)} className={inputCls} /></div>
                <label className="flex items-center gap-2"><input type="checkbox" checked={settings.roundOff || false} onChange={(e) => handleChange("roundOff", e.target.checked)} className="w-4 h-4" /><span className="text-xs">Round Off</span></label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={settings.soundEnabled !== false} onChange={(e) => handleChange("soundEnabled", e.target.checked)} className="w-4 h-4" /><span className="text-xs">Sound</span></label>
              </div>
            </div>

            {/* Fixed Daily Expenses */}
            <div>
              <label className="block text-xs font-bold text-gray-500 mb-2 uppercase">Fixed Daily Expenses (Auto-added to Cash Book)</label>
              {(settings.fixedDailyExpenses || []).map((fe, idx) => (
                <div key={idx} className="flex items-center gap-2 mb-2">
                  <input type="text" value={fe.category} placeholder="Category"
                    onChange={(e) => {
                      const updated = [...(settings.fixedDailyExpenses || [])];
                      updated[idx] = { ...updated[idx], category: e.target.value };
                      setSettings({ ...settings, fixedDailyExpenses: updated });
                    }}
                    className="flex-1 px-2 py-1.5 border border-gray-200 rounded-lg text-sm" />
                  <input type="number" value={fe.amount} placeholder="₹"
                    onChange={(e) => {
                      const updated = [...(settings.fixedDailyExpenses || [])];
                      updated[idx] = { ...updated[idx], amount: Number(e.target.value) };
                      setSettings({ ...settings, fixedDailyExpenses: updated });
                    }}
                    className="w-24 px-2 py-1.5 border border-gray-200 rounded-lg text-sm" />
                  <label className="flex items-center gap-1 text-[10px] text-gray-500 whitespace-nowrap">
                    <input type="checkbox" checked={fe.isFund || false}
                      onChange={(e) => {
                        const updated = [...(settings.fixedDailyExpenses || [])];
                        updated[idx] = { ...updated[idx], isFund: e.target.checked };
                        setSettings({ ...settings, fixedDailyExpenses: updated });
                      }}
                      className="w-3.5 h-3.5 rounded border-gray-300 text-purple-600 focus:ring-purple-500" />
                    Fund
                  </label>
                  <button onClick={() => {
                    const updated = (settings.fixedDailyExpenses || []).filter((_, i) => i !== idx);
                    setSettings({ ...settings, fixedDailyExpenses: updated });
                  }} className="text-red-500 hover:text-red-700 p-1"><HiTrash className="w-4 h-4" /></button>
                </div>
              ))}
              <button onClick={() => {
                const updated = [...(settings.fixedDailyExpenses || []), { category: "", amount: 0, active: true, isFund: false }];
                setSettings({ ...settings, fixedDailyExpenses: updated });
              }} className="text-xs text-coffee font-bold hover:underline flex items-center gap-1">
                <HiPlus className="w-3 h-3" /> Add Fixed Expense
              </button>
            </div>

            <button onClick={save} disabled={saving} className="w-full h-10 bg-coffee text-white rounded-lg text-sm font-bold hover:bg-coffee-dark transition disabled:opacity-50">
              {saving ? "Saving..." : "Save Settings"}
            </button>

            {/* Change Password */}
            <ChangePasswordSection />

            {/* Staff Management (admin/owner only) */}
            <StaffManagementSection />
          </div>
        )}
      </div>
    </div>
  );
}

// CHANGE PASSWORD SECTION inside Settings
function ChangePasswordSection() {
  const [oldPass, setOldPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [passMsg, setPassMsg] = useState("");
  const [passLoading, setPassLoading] = useState(false);

  const handleChangePassword = async () => {
    setPassMsg("");
    if (!oldPass || !newPass || !confirmPass) { setPassMsg("All fields required"); return; }
    if (newPass.length < 6) { setPassMsg("Min 6 characters"); return; }
    if (newPass !== confirmPass) { setPassMsg("Passwords don't match"); return; }
    setPassLoading(true);
    try {
      await authAPI.changePassword(oldPass, newPass);
      setPassMsg("Password changed!");
      setOldPass(""); setNewPass(""); setConfirmPass("");
      setTimeout(() => setPassMsg(""), 3000);
    } catch (err) {
      setPassMsg(err.message || "Failed");
    } finally { setPassLoading(false); }
  };

  const ic = "w-full border border-gray-200 px-3 py-2 h-9 rounded-lg text-sm focus:ring-2 focus:ring-coffee outline-none";

  return (
    <div className="border-t border-gray-200 pt-5 mt-2">
      <h3 className="text-xs font-bold text-gray-500 uppercase mb-2">Change Password</h3>
      <div className="space-y-2">
        <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Current Password</label>
          <input type="password" value={oldPass} onChange={(e) => setOldPass(e.target.value)} placeholder="Current password" className={ic} /></div>
        <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">New Password</label>
          <input type="password" value={newPass} onChange={(e) => setNewPass(e.target.value)} placeholder="Min 6 characters" className={ic} /></div>
        <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Confirm Password</label>
          <input type="password" value={confirmPass} onChange={(e) => setConfirmPass(e.target.value)} placeholder="Re-enter new password" className={ic}
            onKeyDown={(e) => { if (e.key === "Enter") handleChangePassword(); }} /></div>
        {passMsg && <p className={`text-xs font-semibold ${passMsg === "Password changed!" ? "text-green-600" : "text-red-500"}`}>{passMsg}</p>}
        <button onClick={handleChangePassword} disabled={passLoading}
          className="w-full h-9 bg-red-500 text-white rounded-lg text-sm font-bold hover:bg-red-600 transition disabled:opacity-50">
          {passLoading ? "Changing..." : "Change Password"}
        </button>
      </div>
    </div>
  );
}

// STAFF MANAGEMENT — admin/owner can see all, add, edit, delete staff
function StaffManagementSection() {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState({ username: "", password: "", role: "cashier", passcode: "" });
  const [msg, setMsg] = useState("");

  useEffect(() => {
    authAPI.me().then((u) => setCurrentUser(u)).catch(() => {});
    authAPI.getUsers().then((u) => { setUsers(Array.isArray(u) ? u : []); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  const isAdmin = currentUser && ["owner", "admin", "manager"].includes(currentUser.role);

  const refresh = async () => {
    const u = await authAPI.getUsers();
    setUsers(Array.isArray(u) ? u : []);
  };

  const handleSave = async () => {
    setMsg("");
    if (!form.username) { setMsg("Username required"); return; }
    try {
      if (editId) {
        const data = { username: form.username, role: form.role, passcode: form.passcode || "" };
        if (form.password && form.password.length >= 6) data.password = form.password;
        await authAPI.updateUser(editId, data);
        setMsg("Updated!");
      } else {
        if (!form.password || form.password.length < 6) { setMsg("Password min 6 chars"); return; }
        await authAPI.createUser({ ...form });
        setMsg("Created!");
      }
      setShowAdd(false); setEditId(null); setForm({ username: "", password: "", role: "cashier", passcode: "" });
      await refresh();
      setTimeout(() => setMsg(""), 2000);
    } catch (err) { setMsg(err.message || "Failed"); }
  };

  const handleDelete = async (id, name) => {
    if (!confirm(`Delete user "${name}"?`)) return;
    try { await authAPI.deleteUser(id); await refresh(); setMsg("Deleted"); setTimeout(() => setMsg(""), 2000); }
    catch (err) { setMsg(err.message || "Failed"); }
  };

  const startEdit = (u) => {
    setEditId(u._id || u.id);
    setForm({ username: u.username, password: "", role: u.role, passcode: u.passcode || "" });
    setShowAdd(true);
  };

  const roleColors = { owner: "bg-purple-100 text-purple-700", admin: "bg-purple-100 text-purple-700", manager: "bg-blue-100 text-blue-700", cashier: "bg-green-100 text-green-700", kitchen: "bg-orange-100 text-orange-700" };
  const ic = "w-full border border-gray-200 px-3 py-2 h-9 rounded-lg text-sm focus:ring-2 focus:ring-coffee outline-none";

  // Non-admin users only see their own info
  if (!isAdmin) {
    return (
      <div className="border-t border-gray-200 pt-5 mt-2">
        <h3 className="text-xs font-bold text-gray-500 uppercase mb-2">My Account</h3>
        {currentUser && (
          <div className="bg-gray-50 rounded-lg p-3 space-y-1">
            <p className="text-sm font-semibold text-gray-900">{currentUser.username}</p>
            <p className="text-xs text-gray-500">Role: <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${roleColors[currentUser.role] || "bg-gray-100"}`}>{currentUser.role}</span></p>
            {currentUser.lastLogin && <p className="text-[10px] text-gray-400">Last login: {new Date(currentUser.lastLogin).toLocaleString("en-IN")}</p>}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="border-t border-gray-200 pt-5 mt-2">
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-xs font-bold text-gray-500 uppercase">Staff ({users.length})</h3>
        <button onClick={() => { setShowAdd(!showAdd); setEditId(null); setForm({ username: "", password: "", role: "cashier", passcode: "" }); }}
          className="text-[10px] font-bold text-coffee hover:underline">{showAdd ? "Cancel" : "+ Add Staff"}</button>
      </div>

      {msg && <p className={`text-xs font-semibold mb-2 ${msg.includes("!") ? "text-green-600" : "text-red-500"}`}>{msg}</p>}

      {/* Add/Edit Form */}
      {showAdd && (
        <div className="bg-gray-50 rounded-lg p-3 mb-3 space-y-2">
          <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Username</label>
            <input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="staff_name" className={ic} /></div>
          <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">{editId ? "New Password (leave blank to keep)" : "Password"}</label>
            <input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder={editId ? "Leave blank to keep" : "Min 6 chars"} className={ic} /></div>
          <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Passcode (PIN Login)</label>
            <input value={form.passcode} onChange={(e) => setForm({ ...form, passcode: e.target.value.replace(/[^0-9]/g, "").slice(0, 6) })} placeholder="e.g. 1234" inputMode="numeric" maxLength={6} className={ic} />
            <p className="text-[9px] text-gray-400 mt-0.5">Quick PIN login (4-6 digits)</p></div>
          <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Role</label>
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className={ic}>
              <option value="cashier">Cashier</option>
              <option value="kitchen">Kitchen</option>
              <option value="manager">Manager</option>
              <option value="owner">Owner</option>
            </select></div>
          <button onClick={handleSave} className="w-full h-9 bg-coffee text-white rounded-lg text-sm font-bold hover:bg-coffee-dark transition">
            {editId ? "Update Staff" : "Add Staff"}
          </button>
        </div>
      )}

      {/* Staff List */}
      {loading ? (
        <p className="text-xs text-gray-400 text-center py-4">Loading...</p>
      ) : (
        <div className="space-y-1.5">
          {users.map((u) => (
            <div key={u._id || u.id} className="flex items-center justify-between bg-white border border-gray-200 rounded-lg p-2.5">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-semibold text-gray-900">{u.username}</span>
                  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${roleColors[u.role] || "bg-gray-100 text-gray-600"}`}>{u.role}</span>
                  {u.passcode && <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-coffee/10 text-coffee">PIN: {u.passcode}</span>}
                  {currentUser && (u._id === currentUser.id || u.id === currentUser.id) && <span className="text-[9px] text-gray-400">(you)</span>}
                </div>
                {u.lastLogin && <p className="text-[10px] text-gray-400">Last: {new Date(u.lastLogin).toLocaleString("en-IN")}</p>}
              </div>
              <div className="flex gap-1 flex-shrink-0">
                <button onClick={() => startEdit(u)} className="px-2 py-1 text-[10px] font-bold text-coffee bg-coffee/10 rounded hover:bg-coffee/20">Edit</button>
                {currentUser && (u._id !== currentUser.id && u.id !== currentUser.id) && (
                  <button onClick={() => handleDelete(u._id || u.id, u.username)} className="px-2 py-1 text-[10px] font-bold text-red-500 bg-red-50 rounded hover:bg-red-100">Delete</button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ===== PRODUCTS MANAGEMENT POPUP — add/edit products with cost + profit =====
// ===== SALES SUMMARY POPUP =====
function SalesSummaryPopup({ onClose }) {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [date, setDate] = useState("");

  const fetchData = async (d) => {
    setLoading(true);
    try {
      const raw = d ? await reportsAPI.salesSummaryByDate(d) : await reportsAPI.salesSummary();
      const items = raw?.data ?? raw;
      setData(Array.isArray(items) ? items : []);
    } catch {} finally { setLoading(false); }
  };

  useEffect(() => { fetchData(date); }, [date]);

  const { totalSales, totalCost, grossProfit: totalProfit } = calculateSalesSummary(data);

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-2 sm:p-4" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <div className="bg-white rounded-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden shadow-xl flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b px-4 py-3 flex items-center justify-between z-10">
          <h2 className="text-lg font-bold">Sales Summary</h2>
          <div className="flex items-center gap-2">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="border border-gray-200 px-2 py-1 h-8 rounded-lg text-xs" />
            <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg"><HiX className="w-5 h-5" /></button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          {/* Summary cards */}
          <div className="grid grid-cols-3 gap-2 mb-4">
            <div className="bg-green-50 border border-green-200 rounded-lg p-2.5 text-center"><p className="text-[10px] text-green-700">Sales</p><p className="text-sm font-bold text-green-900">₹{totalSales.toFixed(0)}</p></div>
            <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-2.5 text-center"><p className="text-[10px] text-yellow-700">Cost</p><p className="text-sm font-bold text-yellow-900">₹{totalCost.toFixed(0)}</p></div>
            <div className={`${totalProfit >= 0 ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200"} border rounded-lg p-2.5 text-center`}><p className="text-[10px]">{totalProfit >= 0 ? "Profit" : "Loss"}</p><p className={`text-sm font-bold ${totalProfit >= 0 ? "text-green-700" : "text-red-700"}`}>₹{Math.abs(totalProfit).toFixed(0)}</p></div>
          </div>
          {loading ? <div className="text-center py-8"><div className="w-8 h-8 border-4 border-coffee border-t-transparent rounded-full animate-spin mx-auto" /></div> :
          data.length === 0 ? <p className="text-center text-gray-400 text-sm py-8">No data</p> :
          <div className="space-y-1.5">
            <div className="grid grid-cols-12 gap-2 px-3 py-1 text-[10px] font-bold text-gray-400 uppercase">
              <div className="col-span-4">Product</div><div className="col-span-1 text-right">Qty</div><div className="col-span-2 text-right">Sales</div><div className="col-span-2 text-right">Cost</div><div className="col-span-3 text-right">Profit</div>
            </div>
            {data.map((item, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 px-3 py-2 bg-white border border-gray-100 rounded-lg items-center">
                <div className="col-span-4 font-semibold text-sm truncate">{item.name}</div>
                <div className="col-span-1 text-right text-xs text-gray-500">{item.soldQty}</div>
                <div className="col-span-2 text-right text-xs">₹{item.totalSales?.toFixed(0)}</div>
                <div className="col-span-2 text-right text-xs text-gray-500">₹{item.totalCost?.toFixed(0)}</div>
                <div className={`col-span-3 text-right text-xs font-bold ${item.profit >= 0 ? "text-green-600" : "text-red-600"}`}>
                  {item.profit >= 0 ? "+" : ""}₹{item.profit?.toFixed(0)} <span className="text-[9px] text-gray-400">({item.totalSales > 0 ? ((item.profit / item.totalSales) * 100).toFixed(0) : 0}%)</span>
                </div>
              </div>
            ))}
          </div>}
        </div>
      </div>
    </div>
  );
}

// ===== DAILY REPORT POPUP =====
function DailyReportPopup({ onClose }) {
  const [date, setDate] = useState(getISTToday());
  const [report, setReport] = useState(null);
  const [shopName, setShopName] = useState("NELLAI KARUPATTI COFFEE");
  const [loading, setLoading] = useState(true);
  const reportRef = useRef(null);

  useEffect(() => {
    if (!date) return;
    setLoading(true);
    Promise.all([
      reportsAPI.daily(date).catch(() => null),
      settingsAPI.get().catch(() => null),
    ]).then(([rpt, settings]) => {
      const d = rpt?.data ?? rpt;
      setReport(d);
      if (settings?.shopName) setShopName(settings.shopName);
    }).finally(() => setLoading(false));
  }, [date]);

  const fmt = (v) => Number(v || 0).toLocaleString("en-IN");
  const fmtDate = (d) => { try { const parts = d.split("-"); return `${parts[2]}/${parts[1]}/${parts[0]}`; } catch { return d; } };

  const salesData = report?.salesData || [];
  const expenses = report?.expenses || [];
  const payments = report?.payments || {};
  const totalSales = report?.totalSales || 0;
  const totalCost = report?.totalCost || 0;
  const grossProfit = report?.grossProfit || 0;
  const totalExpOut = report?.totalExpensesOut || 0;
  const totalExpIn = report?.totalExpensesIn || 0;
  const netExpenses = report?.netExpenses || 0;
  const netProfit = report?.netProfit || 0;
  const totalOrders = report?.totalOrders || 0;

  const topProducts = [...salesData].sort((a, b) => (b.totalSales || 0) - (a.totalSales || 0)).slice(0, 10);
  const paymentEntries = Object.entries(payments);
  const paymentTotal = paymentEntries.reduce((s, [, v]) => s + v, 0);
  const expOut = expenses.filter(e => e.type === "out");
  const expIn = expenses.filter(e => e.type === "in");
  const totalItems = salesData.reduce((s, p) => s + (p.soldQty || 0), 0);

  // PDF / Print
  const handleDownloadPDF = () => {
    const esc = (s) => String(s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

    const productRows = salesData.sort((a, b) => (b.soldQty || 0) - (a.soldQty || 0)).map(p => {
      const profit = (p.profit || 0);
      return `<tr><td>${esc(p.name)}</td><td class="r">${p.soldQty}</td><td class="r">${p.price}</td><td class="r">${fmt(p.totalSales)}</td><td class="r">${fmt(p.totalCost)}</td><td class="r ${profit >= 0 ? "green" : "red"}">${profit >= 0 ? "+" : ""}${fmt(profit)}</td></tr>`;
    }).join("");

    const payRows = paymentEntries.map(([m, a]) => {
      const pct = paymentTotal > 0 ? ((a / paymentTotal) * 100).toFixed(1) : 0;
      return `<tr><td>${esc(m)}</td><td class="r">${fmt(a)}</td><td class="r">${pct}%</td></tr>`;
    }).join("");

    const expRows = expenses.map(e => {
      return `<tr><td>${esc(e.category)}</td><td>${e.type === "in" ? "IN" : "OUT"}</td><td>${esc(e.method)}</td><td class="r">${e.type === "in" ? "+" : "-"}₹${fmt(e.amount)}</td></tr>`;
    }).join("");

    const html = `<!DOCTYPE html><html><head><title>Daily Report - ${date}</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 11px; color: #333; line-height: 1.4; }
  .header { text-align: center; border-bottom: 2px solid #6F4E37; padding-bottom: 8px; margin-bottom: 12px; }
  .header h1 { font-size: 18px; color: #6F4E37; margin-bottom: 2px; }
  .header p { font-size: 11px; color: #888; }
  .summary { display: flex; gap: 8px; margin-bottom: 14px; flex-wrap: wrap; }
  .card { flex: 1; min-width: 100px; border: 1px solid #e0e0e0; border-radius: 6px; padding: 8px; text-align: center; }
  .card .label { font-size: 9px; color: #888; text-transform: uppercase; letter-spacing: 0.5px; }
  .card .val { font-size: 16px; font-weight: 700; margin-top: 2px; }
  .green { color: #16a34a; } .red { color: #dc2626; } .blue { color: #2563eb; } .brown { color: #6F4E37; }
  h2 { font-size: 12px; color: #6F4E37; text-transform: uppercase; letter-spacing: 1px; margin: 14px 0 6px; border-bottom: 1px solid #f0e6d8; padding-bottom: 3px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  th, td { padding: 4px 6px; border-bottom: 1px solid #f0f0f0; font-size: 10px; }
  th { background: #faf6f0; color: #6F4E37; font-weight: 600; text-align: left; }
  .r { text-align: right; }
  .total-row { font-weight: 700; border-top: 2px solid #6F4E37; background: #faf6f0; }
  .footer { text-align: center; margin-top: 16px; padding-top: 8px; border-top: 1px solid #e0e0e0; font-size: 9px; color: #aaa; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style></head><body>
  <div class="header">
    <h1>${esc(shopName)}</h1>
    <p>Daily Sales Report &middot; ${fmtDate(date)}</p>
  </div>

  <div class="summary">
    <div class="card"><div class="label">Total Sales</div><div class="val green">₹${fmt(totalSales)}</div></div>
    <div class="card"><div class="label">Orders</div><div class="val blue">${totalOrders}</div></div>
    <div class="card"><div class="label">Items Sold</div><div class="val brown">${totalItems}</div></div>
    <div class="card"><div class="label">Cost</div><div class="val" style="color:#888">₹${fmt(totalCost)}</div></div>
    <div class="card"><div class="label">Expenses</div><div class="val red">₹${fmt(totalExpOut)}</div></div>
    <div class="card"><div class="label">Net Profit</div><div class="val ${netProfit >= 0 ? "green" : "red"}">₹${fmt(netProfit)}</div></div>
  </div>

  <h2>Payment Breakdown</h2>
  <table><thead><tr><th>Method</th><th class="r">Amount</th><th class="r">%</th></tr></thead>
  <tbody>${payRows}
  <tr class="total-row"><td>Total</td><td class="r">₹${fmt(paymentTotal)}</td><td class="r">100%</td></tr></tbody></table>

  <h2>Products Sold (${salesData.length} items)</h2>
  <table><thead><tr><th>Product</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Sales</th><th class="r">Cost</th><th class="r">Profit</th></tr></thead>
  <tbody>${productRows}
  <tr class="total-row"><td>Total</td><td class="r">${totalItems}</td><td></td><td class="r">₹${fmt(totalSales)}</td><td class="r">₹${fmt(totalCost)}</td><td class="r ${grossProfit >= 0 ? "green" : "red"}">₹${fmt(grossProfit)}</td></tr></tbody></table>

  ${expenses.length > 0 ? `<h2>Expenses (${expenses.length})</h2>
  <table><thead><tr><th>Category</th><th>Type</th><th>Method</th><th class="r">Amount</th></tr></thead>
  <tbody>${expRows}
  <tr class="total-row"><td colspan="3">Net Expenses (Out - In)</td><td class="r red">₹${fmt(netExpenses)}</td></tr></tbody></table>` : ""}

  <h2>Profit Summary</h2>
  <table>
    <tr><td>Total Sales Revenue</td><td class="r">₹${fmt(totalSales)}</td></tr>
    <tr><td>Less: Product Cost</td><td class="r red">- ₹${fmt(totalCost)}</td></tr>
    <tr style="border-top:1px solid #ccc;font-weight:600"><td>Gross Profit</td><td class="r ${grossProfit >= 0 ? "green" : "red"}">₹${fmt(grossProfit)}</td></tr>
    <tr><td>Less: Net Expenses</td><td class="r red">- ₹${fmt(netExpenses)}</td></tr>
    <tr class="total-row"><td>NET PROFIT</td><td class="r ${netProfit >= 0 ? "green" : "red"}" style="font-size:14px">₹${fmt(netProfit)}</td></tr>
  </table>

  <div class="footer">Generated on ${new Date().toLocaleString("en-IN")} &middot; ${esc(shopName)} POS &middot; Powered by EndlessScript &copy; 2026</div>
</body></html>`;

    const blob = new Blob([html], { type: "text/html" });
    const iframe = document.createElement("iframe");
    iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:none;";
    document.body.appendChild(iframe);
    iframe.contentDocument.open();
    iframe.contentDocument.write(html);
    iframe.contentDocument.close();
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => document.body.removeChild(iframe), 5000);
  };

  // Share as text
  const handleShare = async () => {
    const text = `${shopName} - Daily Report (${fmtDate(date)})
━━━━━━━━━━━━━━━━
Sales: ₹${fmt(totalSales)} (${totalOrders} orders)
Cost: ₹${fmt(totalCost)}
Gross Profit: ₹${fmt(grossProfit)}
Expenses: ₹${fmt(totalExpOut)}
Net Profit: ₹${fmt(netProfit)}
━━━━━━━━━━━━━━━━
${paymentEntries.map(([m, a]) => `${m}: ₹${fmt(a)}`).join(" | ")}
━━━━━━━━━━━━━━━━
Top Products:
${topProducts.slice(0, 5).map((p, i) => `${i + 1}. ${p.name} ×${p.soldQty} = ₹${fmt(p.totalSales)}`).join("\n")}
━━━━━━━━━━━━━━━━
Generated by ${shopName} POS`;

    if (navigator.share) {
      try { await navigator.share({ title: `Daily Report - ${date}`, text }); } catch {}
    } else {
      try { await navigator.clipboard.writeText(text); alert("Report copied to clipboard!"); } catch { alert("Could not copy"); }
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-2 sm:p-4" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <div className="bg-white rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden shadow-xl flex flex-col" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="sticky top-0 bg-coffee-dark text-cream px-4 py-3 flex items-center justify-between z-10">
          <div>
            <h2 className="text-base font-bold font-display">Daily Report</h2>
            <p className="text-[10px] text-cream/60">{shopName}</p>
          </div>
          <div className="flex items-center gap-2">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="border border-white/20 bg-white/10 text-cream px-2 py-1 h-8 rounded-lg text-xs outline-none focus:ring-2 focus:ring-accent" />
            <button onClick={onClose} className="p-1 hover:bg-white/10 rounded-lg"><HiX className="w-5 h-5" /></button>
          </div>
        </div>

        {/* Body */}
        <div ref={reportRef} className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading ? <div className="text-center py-12"><div className="w-8 h-8 border-4 border-coffee border-t-transparent rounded-full animate-spin mx-auto" /></div> : !report ? <p className="text-center text-gray-400 py-12">No data for this date</p> : <>

            {/* Summary Cards */}
            <div className="grid grid-cols-3 gap-2">
              <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-center">
                <p className="text-[9px] text-green-600 font-bold uppercase">Sales</p>
                <p className="text-lg font-bold text-green-700">₹{fmt(totalSales)}</p>
                <p className="text-[10px] text-green-600">{totalOrders} orders &middot; {totalItems} items</p>
              </div>
              <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-center">
                <p className="text-[9px] text-red-600 font-bold uppercase">Expenses</p>
                <p className="text-lg font-bold text-red-700">₹{fmt(totalExpOut)}</p>
                <p className="text-[10px] text-red-600">{expOut.length} items</p>
              </div>
              <div className={`${netProfit >= 0 ? "bg-emerald-50 border-emerald-200" : "bg-red-50 border-red-200"} border rounded-xl p-3 text-center`}>
                <p className={`text-[9px] font-bold uppercase ${netProfit >= 0 ? "text-emerald-600" : "text-red-600"}`}>Net Profit</p>
                <p className={`text-lg font-bold ${netProfit >= 0 ? "text-emerald-700" : "text-red-700"}`}>₹{fmt(netProfit)}</p>
                <p className={`text-[10px] ${netProfit >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                  {totalSales > 0 ? `${((netProfit / totalSales) * 100).toFixed(1)}% margin` : "—"}
                </p>
              </div>
            </div>

            {/* Profit Breakdown */}
            <div className="bg-white border border-gray-200 rounded-xl p-3">
              <h3 className="text-[10px] font-bold text-gray-500 uppercase mb-2">Profit Breakdown</h3>
              <div className="space-y-1.5 text-sm">
                <div className="flex justify-between"><span className="text-gray-600">Sales Revenue</span><span className="font-bold text-green-700">₹{fmt(totalSales)}</span></div>
                <div className="flex justify-between"><span className="text-gray-600">Product Cost</span><span className="font-bold text-gray-500">- ₹{fmt(totalCost)}</span></div>
                <div className="flex justify-between border-t border-gray-100 pt-1"><span className="text-gray-700 font-semibold">Gross Profit</span><span className={`font-bold ${grossProfit >= 0 ? "text-green-700" : "text-red-600"}`}>₹{fmt(grossProfit)}</span></div>
                <div className="flex justify-between"><span className="text-gray-600">Expenses Out</span><span className="font-bold text-red-600">- ₹{fmt(totalExpOut)}</span></div>
                {totalExpIn > 0 && <div className="flex justify-between"><span className="text-gray-600">Expenses In</span><span className="font-bold text-green-600">+ ₹{fmt(totalExpIn)}</span></div>}
                <div className="flex justify-between border-t-2 border-coffee pt-1.5">
                  <span className="font-bold text-gray-800">NET PROFIT</span>
                  <span className={`text-base font-bold ${netProfit >= 0 ? "text-emerald-700" : "text-red-700"}`}>₹{fmt(netProfit)}</span>
                </div>
              </div>
            </div>

            {/* Payment Breakdown */}
            {paymentEntries.length > 0 && (
              <div className="bg-white border border-gray-200 rounded-xl p-3">
                <h3 className="text-[10px] font-bold text-gray-500 uppercase mb-2">Payment Methods</h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {paymentEntries.map(([method, amount], i) => {
                    const pct = paymentTotal > 0 ? ((amount / paymentTotal) * 100).toFixed(0) : 0;
                    const colors = { Cash: "bg-green-50 border-green-200 text-green-700", Upi: "bg-blue-50 border-blue-200 text-blue-700", UPI: "bg-blue-50 border-blue-200 text-blue-700", Card: "bg-purple-50 border-purple-200 text-purple-700" };
                    const color = colors[method] || "bg-gray-50 border-gray-200 text-gray-700";
                    return (
                      <div key={i} className={`border rounded-lg p-2 text-center ${color}`}>
                        <p className="text-[10px] font-semibold">{method}</p>
                        <p className="text-sm font-bold">₹{fmt(amount)}</p>
                        <p className="text-[9px] opacity-70">{pct}%</p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Top Products */}
            {topProducts.length > 0 && (
              <div className="bg-white border border-gray-200 rounded-xl p-3">
                <h3 className="text-[10px] font-bold text-gray-500 uppercase mb-2">Products Sold ({salesData.length})</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-gray-200">
                        <th className="text-left py-1.5 px-1 text-gray-500">#</th>
                        <th className="text-left py-1.5 px-1 text-gray-500">Product</th>
                        <th className="text-right py-1.5 px-1 text-gray-500">Qty</th>
                        <th className="text-right py-1.5 px-1 text-gray-500">Sales</th>
                        <th className="text-right py-1.5 px-1 text-gray-500">Profit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {salesData.sort((a, b) => (b.soldQty || 0) - (a.soldQty || 0)).map((p, i) => {
                        const profit = p.profit || 0;
                        return (
                          <tr key={i} className="border-b border-gray-50">
                            <td className="py-1.5 px-1 text-gray-400">{i + 1}</td>
                            <td className="py-1.5 px-1 font-medium text-gray-800 max-w-[120px] truncate">{p.name}</td>
                            <td className="py-1.5 px-1 text-right text-gray-600">{p.soldQty}</td>
                            <td className="py-1.5 px-1 text-right font-semibold text-coffee">₹{fmt(p.totalSales)}</td>
                            <td className={`py-1.5 px-1 text-right font-bold ${profit >= 0 ? "text-green-600" : "text-red-600"}`}>{profit >= 0 ? "+" : ""}₹{fmt(profit)}</td>
                          </tr>
                        );
                      })}
                      <tr className="border-t-2 border-coffee font-bold">
                        <td className="py-1.5 px-1" colSpan={2}>Total</td>
                        <td className="py-1.5 px-1 text-right">{totalItems}</td>
                        <td className="py-1.5 px-1 text-right text-coffee">₹{fmt(totalSales)}</td>
                        <td className={`py-1.5 px-1 text-right ${grossProfit >= 0 ? "text-green-700" : "text-red-700"}`}>₹{fmt(grossProfit)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Expenses Detail */}
            {expenses.length > 0 && (
              <div className="bg-white border border-gray-200 rounded-xl p-3">
                <h3 className="text-[10px] font-bold text-gray-500 uppercase mb-2">Expenses ({expenses.length})</h3>
                <div className="space-y-1">
                  {expenses.map((e, i) => (
                    <div key={i} className={`flex justify-between items-center px-2.5 py-1.5 rounded-lg text-xs ${e.type === "in" ? "bg-green-50 border border-green-100" : "bg-red-50 border border-red-100"}`}>
                      <div className="flex items-center gap-2">
                        <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${e.type === "in" ? "bg-green-200 text-green-800" : "bg-red-200 text-red-800"}`}>{e.type === "in" ? "IN" : "OUT"}</span>
                        <span className="font-semibold text-gray-800">{e.category}</span>
                        <span className="text-gray-400">{e.method}</span>
                        {e.notes && <span className="text-gray-400">· {e.notes}</span>}
                      </div>
                      <span className={`font-bold ${e.type === "in" ? "text-green-700" : "text-red-700"}`}>
                        {e.type === "in" ? "+" : "-"}₹{fmt(e.amount)}
                      </span>
                    </div>
                  ))}
                  <div className="flex justify-between items-center px-2.5 py-2 border-t-2 border-gray-300 mt-1 font-bold text-sm">
                    <span>Net Expenses</span>
                    <span className="text-red-700">₹{fmt(netExpenses)}</span>
                  </div>
                </div>
              </div>
            )}

          </>}
        </div>

        {/* Footer Actions */}
        {!loading && report && (
          <div className="sticky bottom-0 bg-white border-t px-4 py-3 flex gap-2">
            <button onClick={handleDownloadPDF} className="flex-1 h-11 bg-coffee text-cream rounded-xl font-semibold text-sm flex items-center justify-center gap-2 active:bg-coffee-dark transition">
              <HiPrinter className="w-4 h-4" /> Download / Print
            </button>
            <button onClick={handleShare} className="flex-1 h-11 bg-gray-100 text-gray-700 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 active:bg-gray-200 transition">
              <HiShare className="w-4 h-4" /> Share
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ===== DAILY EXPENSE POPUP =====
function DailyExpensePopup({ onClose, expenseCats = DEFAULT_EXPENSE_CATS, onCatsChange }) {
  const [date, setDate] = useState(getISTToday());
  const [expenses, setExpenses] = useState([]);
  const [todayIncome, setTodayIncome] = useState(0);
  const [todayOrders, setTodayOrders] = useState(0);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({ category: "", amount: "", notes: "", type: "out", method: "Cash" });
  const [editId, setEditId] = useState(null);
  const [msg, setMsg] = useState("");
  const [newCat, setNewCat] = useState("");
  const [showAddCat, setShowAddCat] = useState(false);

  const addCategory = async () => {
    const name = newCat.trim();
    if (!name || expenseCats.includes(name)) { setNewCat(""); setShowAddCat(false); return; }
    const updated = [...expenseCats, name];
    try { await settingsAPI.update({ expenseCategories: updated }); } catch {}
    if (onCatsChange) onCatsChange(updated);
    setForm({ ...form, category: name });
    setNewCat(""); setShowAddCat(false);
  };

  const fetchExpenses = async () => {
    setLoading(true);
    try {
      const [expData, ordData] = await Promise.all([
        expensesAPI.getByDate(date).catch(() => []),
        ordersAPI.getAll({ date, status: "completed", limit: 500 }).catch(() => ({ orders: [] })),
      ]);
      const items = expData?.expenses || (Array.isArray(expData) ? expData : []);
      setExpenses(items.map((e) => ({ ...e, id: e._id || e.id })));
      const orders = ordData?.orders || (Array.isArray(ordData) ? ordData : []);
      const income = orders.reduce((sum, o) => sum + (o.grandTotal || 0), 0);
      setTodayIncome(income);
      setTodayOrders(orders.length);
    } catch {} finally { setLoading(false); }
  };

  useEffect(() => { fetchExpenses(); }, [date]);

  const { totalIn, totalOut } = calculateExpenseSummary(expenses);

  const handleSubmit = async () => {
    if (!form.category || !form.amount) { setMsg("Category & amount required"); return; }
    setMsg("");
    const payload = { ...form, amount: Number(form.amount), date, createdAt: new Date().toISOString() };
    try {
      const result = editId
        ? await expensesAPI.update(editId, payload)
        : await expensesAPI.create(payload);
      if (result.success !== false) { setForm({ category: "", amount: "", notes: "", type: "out", method: "Cash" }); setEditId(null); fetchExpenses(); setMsg(editId ? "Updated!" : "Added!"); setTimeout(() => setMsg(""), 2000); }
      else setMsg(result.error || "Failed");
    } catch (err) { setMsg(err.message || "Error"); }
  };

  const handleDelete = async (id) => {
    if (!confirm("Delete?")) return;
    try { await expensesAPI.delete(id); fetchExpenses(); } catch {}
  };

  const ic = "w-full border border-gray-200 px-3 py-2 h-9 rounded-lg text-sm focus:ring-2 focus:ring-coffee outline-none";

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-2 sm:p-4" data-popup="expense" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <div className="bg-white rounded-2xl w-full max-w-xl max-h-[85vh] overflow-hidden shadow-xl flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b px-4 py-3 flex items-center justify-between z-10">
          <h2 className="text-lg font-bold">Daily Expenses</h2>
          <div className="flex items-center gap-2">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="border border-gray-200 px-2 py-1 h-8 rounded-lg text-xs" />
            <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg"><HiX className="w-5 h-5" /></button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {msg && <p className={`text-xs font-bold text-center ${msg.includes("!") ? "text-green-600" : "text-red-500"}`}>{msg}</p>}
          {/* Form */}
          <div className="grid grid-cols-2 gap-2">
            <div className="relative">
              <select value={form.category} onChange={(e) => { if (e.target.value === "__add__") { setShowAddCat(true); } else { setForm({ ...form, category: e.target.value }); }}} className={ic} required>
                <option value="">Category</option>
                {expenseCats.map((c) => <option key={c} value={c}>{c}</option>)}
                <option value="__add__">+ Add New...</option>
              </select>
            </div>
            <input type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleSubmit(); } }} placeholder="₹ Amount" className={ic} />
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className={ic}><option value="out">Out</option><option value="in">In</option></select>
            <select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })} className={ic}><option>Cash</option><option>UPI</option><option>Card</option><option>Bank</option></select>
          </div>
          {showAddCat && (
            <div className="flex gap-2">
              <input type="text" value={newCat} onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCategory(); }}} placeholder="New category name" className={`${ic} flex-1`} autoFocus />
              <button onClick={addCategory} className="px-3 h-9 bg-coffee text-white rounded-lg text-xs font-bold">Add</button>
              <button onClick={() => { setShowAddCat(false); setNewCat(""); }} className="px-2 h-9 bg-gray-100 text-gray-600 rounded-lg text-xs">✕</button>
            </div>
          )}
          <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleSubmit(); } }} placeholder="Notes" className={ic} />
          <button onClick={handleSubmit} className={`w-full h-9 ${editId ? "bg-accent" : "bg-coffee"} text-white rounded-lg text-sm font-bold hover:opacity-90`}>{editId ? "Update" : "Add Expense"}</button>

          {/* Today's Income */}
          <div className="bg-coffee/5 border border-coffee/20 rounded-xl p-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-coffee uppercase">Today&apos;s Income</span>
              <span className="text-[10px] text-gray-400">{todayOrders} orders</span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs font-bold">
              <div className="bg-green-50 text-green-700 text-center p-2 rounded-lg">
                <p className="text-[9px] opacity-70">Sales</p>
                <p>₹{todayIncome.toFixed(0)}</p>
              </div>
              <div className="bg-red-50 text-red-700 text-center p-2 rounded-lg">
                <p className="text-[9px] opacity-70">Expenses</p>
                <p>₹{totalOut.toFixed(0)}</p>
              </div>
              <div className={`text-center p-2 rounded-lg ${(todayIncome - totalOut + totalIn) >= 0 ? "bg-emerald-50 text-emerald-700" : "bg-red-100 text-red-700"}`}>
                <p className="text-[9px] opacity-70">Remaining</p>
                <p>₹{(todayIncome - totalOut + totalIn).toFixed(0)}</p>
              </div>
            </div>
          </div>

          {/* Expense Summary */}
          <div className="grid grid-cols-3 gap-2 text-xs font-bold">
            <div className="bg-green-50 text-green-700 text-center p-2 rounded-lg">In: ₹{totalIn.toFixed(0)}</div>
            <div className="bg-red-50 text-red-700 text-center p-2 rounded-lg">Out: ₹{totalOut.toFixed(0)}</div>
            <div className="bg-gray-100 text-gray-800 text-center p-2 rounded-lg">Net: ₹{(totalIn - totalOut).toFixed(0)}</div>
          </div>

          {/* List */}
          {loading ? <p className="text-center text-gray-400 text-xs py-4">Loading...</p> :
          expenses.length === 0 ? <p className="text-center text-gray-400 text-xs py-4">No expenses</p> :
          <div className="space-y-1">{expenses.map((e) => (
            <div key={e.id} className={`flex justify-between items-center px-3 py-2 rounded-lg border ${e.type === "in" ? "bg-green-50 border-green-100" : "bg-red-50 border-red-100"}`}>
              <div><span className="font-semibold text-sm">{e.category}</span> <span className="text-[10px] text-gray-400">{e.method}</span>{e.notes && <span className="text-[10px] text-gray-400 ml-1">· {e.notes}</span>}</div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-sm">₹{Number(e.amount).toFixed(0)}</span>
                <button onClick={() => { setEditId(e.id); setForm({ category: e.category, amount: e.amount, notes: e.notes || "", type: e.type || "out", method: e.method || "Cash" }); }} className="text-[9px] text-coffee font-bold">Edit</button>
                <button onClick={() => handleDelete(e.id)} className="text-[9px] text-red-500 font-bold">Del</button>
              </div>
            </div>
          ))}</div>}
        </div>
      </div>
    </div>
  );
}

function ProductsPopup({ onClose, onProductsChanged, productCats = DEFAULT_PRODUCT_CATS, onCatsChange }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState({ name: "", price: "", purchaseRate: "", mrp: "", type: "", brand: "", sku: "", barcode: "", unit: "pcs", trackStock: false, stock: "", lowStockAlert: "", description: "", imageUrl: "", isAvailable: true });
  const [msg, setMsg] = useState("");
  const [search, setSearch] = useState("");
  const [filterCat, setFilterCat] = useState("");
  const formRef = useRef(null);
  const [newCat, setNewCat] = useState("");
  const [showAddCat, setShowAddCat] = useState(false);
  const [brands, setBrands] = useState([]);
  const popupRouter = useRouter();

  const cats = {};
  productCats.forEach((c, i) => { cats[i + 1] = c; });

  useEffect(() => {
    settingsAPI.get().then((st) => setBrands(st?.productBrands || [])).catch(() => {});
  }, []);

  const addCategory = async () => {
    const name = newCat.trim();
    if (!name || productCats.includes(name)) { setNewCat(""); setShowAddCat(false); return; }
    const updated = [...productCats, name];
    try { await settingsAPI.update({ productCategories: updated }); } catch {}
    if (onCatsChange) onCatsChange(updated);
    setForm({ ...form, type: String(updated.length) }); // new type = last index + 1
    setNewCat(""); setShowAddCat(false);
  };

  const fetchItems = async () => {
    try {
      const data = await productsAPI.getAll();
      setItems(Array.isArray(data) ? data.map((i) => ({ ...i, id: i._id || i.id })) : []);
    } catch {} finally { setLoading(false); }
  };

  useEffect(() => { fetchItems(); }, []);

  const resetForm = () => { setForm({ name: "", price: "", purchaseRate: "", mrp: "", type: "", brand: "", sku: "", barcode: "", unit: "pcs", trackStock: false, stock: "", lowStockAlert: "", description: "", imageUrl: "", isAvailable: true }); setEditId(null); setShowForm(false); };

  const handleSubmit = async () => {
    if (!form.name || !form.price || !form.type) { setMsg("Name, price, category required"); return; }
    setMsg("");
    try {
      const body = {
        ...form,
        price: Number(form.price),
        purchaseRate: Number(form.purchaseRate || 0),
        mrp: Number(form.mrp || 0),
        type: Number(form.type),
        isAvailable: form.isAvailable,
        brand: (form.brand || "").trim(),
        sku: (form.sku || "").trim(),
        barcode: (form.barcode || "").trim(),
        unit: form.unit || "pcs",
        trackStock: Boolean(form.trackStock),
        stock: Number(form.stock || 0),
        lowStockAlert: Number(form.lowStockAlert || 0),
      };
      if (editId) { await productsAPI.update(editId, body); } else { await productsAPI.create(body); }
      setMsg(editId ? "Updated!" : "Added!"); resetForm(); fetchItems(); if (onProductsChanged) onProductsChanged(); setTimeout(() => setMsg(""), 2000);
    } catch (err) { setMsg(err.message || "Error saving"); }
  };

  const handleDelete = async (id, name, e) => {
    e.stopPropagation();
    if (!confirm(`Delete "${name}"?`)) return;
    try { await productsAPI.delete(id); fetchItems(); if (onProductsChanged) onProductsChanged(); setMsg("Deleted"); setTimeout(() => setMsg(""), 2000); }
    catch { setMsg("Delete failed"); }
  };

  const startEdit = (p) => {
    setEditId(p.id); setForm({
      name: p.name, price: p.price, purchaseRate: p.purchaseRate || 0, mrp: p.mrp || 0, type: p.type,
      brand: p.brand || "", sku: p.sku || "", barcode: p.barcode || "", unit: p.unit || "pcs",
      trackStock: !!p.trackStock, stock: p.stock ?? "", lowStockAlert: p.lowStockAlert || "",
      description: p.description || "", imageUrl: p.imageUrl || "", isAvailable: p.isAvailable !== false,
    });
    setShowForm(true);
    setTimeout(() => { formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, 100);
  };

  const filtered = items.filter((i) => {
    if (filterCat && i.type !== Number(filterCat)) return false;
    if (search) {
      const q = search.toLowerCase();
      const hay = `${i.name} ${i.sku || ""} ${i.barcode || ""} ${i.brand || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const ic = "w-full border border-gray-200 px-3 py-2 h-9 rounded-lg text-sm focus:ring-2 focus:ring-coffee outline-none";

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-2 sm:p-4" onClick={onClose} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }} data-popup="products">
      <div className="bg-white rounded-2xl w-full max-w-3xl max-h-[90vh] overflow-hidden shadow-xl flex flex-col" onClick={(e) => e.stopPropagation()}>

        {/* Sticky Header + Search + Form */}
        <div className="flex-shrink-0 bg-white z-10">
          {/* Title bar */}
          <div className="border-b border-gray-200 px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <h2 className="text-lg font-bold text-gray-900">Products ({items.length})</h2>
              <button onClick={() => { setShowForm(!showForm); if (showForm) resetForm(); }}
                className={`text-xs font-bold px-3 py-1.5 rounded-lg transition ${showForm ? "bg-gray-200 text-gray-700" : "bg-coffee text-white hover:bg-coffee-dark"}`}>
                {showForm ? "✕ Cancel" : "+ Add Product"}
              </button>
              <button onClick={() => popupRouter.push("/inventory")}
                className="text-xs font-bold px-3 py-1.5 rounded-lg border border-gray-200 text-gray-600 hover:border-coffee hover:text-coffee transition"
                title="Categories, brands, stock, bulk edit and CSV">
                Full manager →
              </button>
            </div>
            <div className="flex items-center gap-2">
              {msg && <span className={`text-xs font-bold ${msg.includes("!") || msg === "Deleted" ? "text-green-600" : "text-red-500"}`}>{msg}</span>}
              <button onClick={onClose} className="p-1.5 hover:bg-gray-100 rounded-lg transition"><HiX className="w-5 h-5 text-gray-400" /></button>
            </div>
          </div>

          {/* Add/Edit Form — sticky below header */}
          {showForm && (
            <div ref={formRef} className="border-b border-gray-200 bg-amber-50 px-4 py-3 space-y-2">
              <p className="text-xs font-bold text-coffee uppercase">{editId ? "Edit Product" : "Add New Product"}</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="col-span-2"><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Product Name *</label>
                  <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Filter Coffee" className={ic} autoFocus /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Category *</label>
                  <select value={form.type} onChange={(e) => { if (e.target.value === "__add__") { setShowAddCat(true); } else { setForm({ ...form, type: e.target.value }); }}} className={ic}>
                    <option value="">Select</option>
                    {Object.entries(cats).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    <option value="__add__">+ Add New...</option>
                  </select>
                  {showAddCat && (
                    <div className="flex gap-1 mt-1">
                      <input type="text" value={newCat} onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCategory(); }}} placeholder="New category" className="flex-1 px-2 py-1 border border-gray-200 rounded text-xs" autoFocus />
                      <button onClick={addCategory} className="px-2 py-1 bg-coffee text-white rounded text-[10px] font-bold">Add</button>
                      <button onClick={() => { setShowAddCat(false); setNewCat(""); }} className="px-1 py-1 text-gray-400 text-xs">✕</button>
                    </div>
                  )}</div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Sell Price (₹) *</label>
                  <input type="number" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder="50" className={ic} /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Cost Price (₹)</label>
                  <input type="number" value={form.purchaseRate} onChange={(e) => setForm({ ...form, purchaseRate: e.target.value })} placeholder="20" className={ic} /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">MRP (₹)</label>
                  <input type="number" value={form.mrp} onChange={(e) => setForm({ ...form, mrp: e.target.value })} placeholder="60" className={ic} /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Brand</label>
                  <input list="pos-brand-list" value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} placeholder="Amul" className={ic} />
                  <datalist id="pos-brand-list">{brands.map((b) => <option key={b} value={b} />)}</datalist></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">SKU / Code</label>
                  <input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} placeholder="KC-001" className={ic} /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Barcode</label>
                  <input value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} placeholder="890..." className={ic} /></div>
                <div><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Unit</label>
                  <select value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} className={ic}>
                    {["pcs","cup","plate","packet","bottle","kg","g","ltr","ml"].map((u) => <option key={u} value={u}>{u}</option>)}
                  </select></div>
                <div className="col-span-2"><label className="block text-[10px] font-bold text-gray-400 mb-0.5 uppercase">Image</label>
                  <ImageUpload compact value={form.imageUrl} query={form.name} onChange={(url) => setForm((f) => ({ ...f, imageUrl: url }))} /></div>
              </div>

              {/* Stock — off for made-to-order items, on for anything you count */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={!!form.trackStock} onChange={(e) => setForm({ ...form, trackStock: e.target.checked })}
                    className="w-4 h-4 accent-coffee" />
                  <span className="text-xs font-bold text-gray-600">Track stock</span>
                </label>
                {form.trackStock && (
                  <>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-bold text-gray-400 uppercase">Qty</span>
                      <input type="number" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} placeholder="0"
                        className="w-20 border border-gray-200 px-2 h-9 rounded-lg text-sm text-center focus:ring-2 focus:ring-coffee outline-none" />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-bold text-gray-400 uppercase">Alert at</span>
                      <input type="number" value={form.lowStockAlert} onChange={(e) => setForm({ ...form, lowStockAlert: e.target.value })} placeholder="0"
                        className="w-20 border border-gray-200 px-2 h-9 rounded-lg text-sm text-center focus:ring-2 focus:ring-coffee outline-none" />
                    </div>
                  </>
                )}
              </div>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setForm({ ...form, isAvailable: !form.isAvailable })}
                    className={`w-10 h-5 rounded-full transition relative ${form.isAvailable ? "bg-green-500" : "bg-gray-300"}`}>
                    <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition ${form.isAvailable ? "left-5" : "left-0.5"}`} />
                  </button>
                  <span className={`text-xs font-semibold ${form.isAvailable ? "text-green-600" : "text-red-500"}`}>{form.isAvailable ? "Active" : "Hidden"}</span>
                </div>
                {form.price && form.purchaseRate ? (
                  <span className={`text-xs font-bold ${Number(form.price) - Number(form.purchaseRate) >= 0 ? "text-green-600" : "text-red-600"}`}>
                    Profit: ₹{(Number(form.price) - Number(form.purchaseRate)).toFixed(0)} ({((Number(form.price) - Number(form.purchaseRate)) / Number(form.price) * 100).toFixed(0)}%)
                  </span>
                ) : null}
                <div className="flex-1" />
                <button onClick={resetForm} className="px-3 h-8 text-xs font-bold text-gray-600 bg-gray-200 rounded-lg hover:bg-gray-300 transition">Cancel</button>
                <button onClick={handleSubmit} className="px-4 h-8 bg-coffee text-white rounded-lg text-xs font-bold hover:bg-coffee-dark transition">
                  {editId ? "Update" : "Add Product"}
                </button>
              </div>
            </div>
          )}

          {/* Search + Filter — sticky */}
          <div className="border-b border-gray-100 px-4 py-2 flex gap-2 bg-gray-50">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search products..."
              className="flex-1 border border-gray-200 px-3 py-1.5 h-8 rounded-lg text-sm bg-white focus:ring-2 focus:ring-coffee outline-none" />
            <select value={filterCat} onChange={(e) => setFilterCat(e.target.value)}
              className="border border-gray-200 px-2 py-1.5 h-8 rounded-lg text-xs bg-white">
              <option value="">All ({items.length})</option>
              {Object.entries(cats).map(([k, v]) => {
                const cnt = items.filter((i) => i.type === Number(k)).length;
                return cnt > 0 ? <option key={k} value={k}>{v} ({cnt})</option> : null;
              })}
            </select>
          </div>
        </div>

        {/* Scrollable Product List */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="text-center py-8"><div className="w-8 h-8 border-4 border-coffee border-t-transparent rounded-full animate-spin mx-auto" /></div>
          ) : filtered.length === 0 ? (
            <p className="text-center text-gray-400 text-sm py-8">No products found</p>
          ) : (
            <div className="divide-y divide-gray-100">
              {/* Column header */}
              <div className="hidden sm:grid grid-cols-12 gap-2 px-4 py-1.5 text-[10px] font-bold text-gray-400 uppercase bg-gray-50 sticky top-0">
                <div className="col-span-1"></div>
                <div className="col-span-3">Product</div>
                <div className="col-span-2">Category</div>
                <div className="col-span-1 text-right">Cost</div>
                <div className="col-span-1 text-right">Sell</div>
                <div className="col-span-2 text-right">Profit</div>
                <div className="col-span-2 text-right">Actions</div>
              </div>
              {filtered.map((p) => {
                const profit = (p.price || 0) - (p.purchaseRate || 0);
                const stockBadge = p.trackStock
                  ? (Number(p.stock) || 0) <= 0
                    ? { t: "Out", c: "bg-red-100 text-red-700" }
                    : { t: `${p.stock} ${p.unit || ""}`, c: "bg-green-100 text-green-700" }
                  : null;
                const margin = p.price > 0 ? (profit / p.price * 100).toFixed(0) : 0;
                const isEditing = editId === p.id;
                const imgSrc = imageSrc(p.imageUrl);
                return (
                  <div key={p.id} onClick={() => startEdit(p)}
                    className={`grid grid-cols-12 gap-2 items-center px-4 py-2.5 cursor-pointer transition hover:bg-amber-50 ${isEditing ? "bg-amber-50 border-l-4 border-l-coffee" : ""}`}>
                    {/* Thumbnail */}
                    <div className="col-span-2 sm:col-span-1">
                      <div className="w-9 h-9 rounded-lg overflow-hidden bg-gray-100 flex-shrink-0">
                        {imgSrc ? (
                          <img src={imgSrc} alt="" className="w-full h-full object-cover" loading="lazy" onError={(e) => { e.target.style.display = "none"; }} />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-gray-300 text-sm">☕</div>
                        )}
                      </div>
                    </div>
                    <div className="col-span-10 sm:col-span-3 min-w-0 flex items-center gap-1.5">
                      <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${p.isAvailable !== false ? "bg-green-500" : "bg-red-400"}`} />
                      <p className={`font-semibold text-sm truncate ${p.isAvailable !== false ? "text-gray-900" : "text-gray-400 line-through"}`}>{p.name}</p>
                    </div>
                    <div className="col-span-4 sm:col-span-2 flex flex-wrap items-center gap-1">
                      <span className="text-[10px] bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded">{cats[p.type] || "Other"}</span>
                      {p.brand && <span className="text-[10px] bg-indigo-50 text-indigo-600 px-1.5 py-0.5 rounded">{p.brand}</span>}
                      {stockBadge && <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${stockBadge.c}`}>{stockBadge.t}</span>}
                    </div>
                    <div className="col-span-2 sm:col-span-1 text-right text-xs text-gray-500">₹{p.purchaseRate || 0}</div>
                    <div className="col-span-2 sm:col-span-1 text-right text-xs font-bold text-gray-900">₹{p.price}</div>
                    <div className="col-span-2 sm:col-span-2 text-right">
                      <span className={`text-xs font-bold ${profit >= 0 ? "text-green-600" : "text-red-600"}`}>
                        {profit >= 0 ? "+" : ""}₹{profit} <span className="text-[9px] text-gray-400">({margin}%)</span>
                      </span>
                    </div>
                    <div className="col-span-2 sm:col-span-2 flex gap-1 justify-end">
                      <button onClick={(e) => { e.stopPropagation(); startEdit(p); }} className="px-2 py-1 text-[10px] font-bold text-coffee bg-coffee/10 rounded hover:bg-coffee/20 transition">Edit</button>
                      <button onClick={(e) => handleDelete(p.id, p.name, e)} className="px-2 py-1 text-[10px] font-bold text-red-500 bg-red-50 rounded hover:bg-red-100 transition">Del</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
