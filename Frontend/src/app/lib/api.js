/**
 * Karupatti Coffee — Centralized API Client
 * All backend calls go through here.
 * Uses JWT auth with token stored in localStorage.
 */

import { clearAuth } from "./authUtils";

const BASE_URL = process.env.NEXT_PUBLIC_API_BASE || "http://localhost:5001";

/**
 * Base fetch helper — auto-attaches JWT token from localStorage
 * and handles 401 responses by clearing auth and redirecting.
 */
async function apiFetch(endpoint, options = {}) {
  const headers = { ...(options.headers || {}) };

  // Only set Content-Type for JSON bodies (not FormData)
  if (!(options.body instanceof FormData)) {
    headers["Content-Type"] = headers["Content-Type"] || "application/json";
  }

  if (typeof window !== "undefined") {
    const token = localStorage.getItem("token");
    if (token) headers["Authorization"] = `Bearer ${token}`;
  }

  let res;
  try {
    res = await fetch(`${BASE_URL}${endpoint}`, { ...options, headers });
  } catch (err) {
    throw new Error("Network error — check your connection");
  }

  if (res.status === 401) {
    if (typeof window !== "undefined" && !endpoint.includes("/api/auth/me")) {
      clearAuth();
      window.location.href = "/";
    }
    throw new Error("Unauthorized — session expired");
  }

  let json;
  try {
    json = await res.json();
  } catch {
    throw new Error(`Server error ${res.status} — invalid response`);
  }

  if (!res.ok) {
    // Keep the server's payload on the error — some endpoints answer a refusal
    // with the detail the UI needs (e.g. which categories still hold products).
    const err = new Error(json.error || json.message || `API error ${res.status}`);
    err.status = res.status;
    err.data = json;
    throw err;
  }

  if (json && json.success && json.data !== undefined) {
    return json.data;
  }
  return json;
}

// Auth
export const authAPI = {
  login: (username, password) =>
    apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  loginPin: (passcode) =>
    apiFetch("/api/auth/login-pin", {
      method: "POST",
      body: JSON.stringify({ passcode }),
    }),
  me: () => apiFetch("/api/auth/me"),
  changePassword: (oldPassword, newPassword) =>
    apiFetch("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ oldPassword, newPassword }),
    }),
  // Staff management
  getUsers: () => apiFetch("/api/auth/users"),
  createUser: (data) => apiFetch("/api/auth/users", { method: "POST", body: JSON.stringify(data) }),
  updateUser: (id, data) => apiFetch(`/api/auth/users/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteUser: (id) => apiFetch(`/api/auth/users/${id}`, { method: "DELETE" }),
};

/**
 * Image URL → something an <img> can load.
 * Images stored in MongoDB come back as "/api/images/<id>" and live on the API host.
 */
export function imageSrc(url) {
  if (!url) return null;
  const u = String(url).replace(/[\r\n]+/g, "").trim();
  if (!u) return null;
  if (u.startsWith("/api/")) return `${BASE_URL}${u}`;
  return u;
}

// Images — stored in MongoDB
export const imagesAPI = {
  /** dataUrl: "data:image/webp;base64,..." → { id, url, size } */
  upload: (dataUrl) =>
    apiFetch("/api/images", { method: "POST", body: JSON.stringify({ data: dataUrl }) }),
  /** Search the web (Pixabay) for a product photo — nothing is stored until one is picked. */
  search: (q) => apiFetch(`/api/images/search?q=${encodeURIComponent(q)}`),
  /** Copy a picked web photo into MongoDB → { url } */
  fromWeb: (hit) =>
    apiFetch("/api/images/from-web", { method: "POST", body: JSON.stringify({ image: hit.image, page: hit.page }) }),
  /** Find photos for every product that has none (runs in the background on the server). */
  autoFill: () => apiFetch("/api/images/auto-fill", { method: "POST" }),
  autoFillStatus: () => apiFetch("/api/images/auto-fill/status"),
  /** Remove an upload that was never saved on a product (server refuses if in use). */
  remove: (url) => {
    const m = String(url || "").match(/\/api\/images\/([a-f0-9]{24})/i);
    return m ? apiFetch(`/api/images/${m[1]}`, { method: "DELETE" }).catch(() => {}) : Promise.resolve();
  },
};

// Held bills — stored in MongoDB, shared by every counter
export const heldBillsAPI = {
  list: () => apiFetch("/api/held-bills"),
  save: (bill) => apiFetch("/api/held-bills", { method: "POST", body: JSON.stringify(bill) }),
  remove: (id) => apiFetch(`/api/held-bills/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

// Products
export const productsAPI = {
  /** params: category, available, brand, search, stock ("in"|"out"|"low") */
  getAll: (params = {}) => {
    const clean = Object.fromEntries(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")
    );
    const query = new URLSearchParams(clean).toString();
    return apiFetch(`/api/products${query ? `?${query}` : ""}`);
  },
  getCategories: () => apiFetch("/api/products/categories"),
  /** Subs (brands) under each category */
  subs: {
    list: () => apiFetch("/api/products/category-subs"),
    add: (category, name) => apiFetch("/api/products/category-subs", { method: "POST", body: JSON.stringify({ category, name }) }),
    rename: (category, from, to) => apiFetch("/api/products/category-subs/rename", { method: "PUT", body: JSON.stringify({ category, from, to }) }),
    remove: (category, name) => apiFetch("/api/products/category-subs", { method: "DELETE", body: JSON.stringify({ category, name }) }),
    merge: (from, into, sub) => apiFetch("/api/products/category-subs/merge", { method: "POST", body: JSON.stringify({ from, into, sub }) }),
    assign: (productIds, sub, category) => apiFetch("/api/products/category-subs/assign", { method: "PUT", body: JSON.stringify({ productIds, sub: sub ?? null, ...(category ? { category } : {}) }) }),
  },
  /** Download every product as the sync-format Excel file (triggers a browser download). */
  downloadExcel: async () => {
    const token = typeof window !== "undefined" ? localStorage.getItem("token") : null;
    let res;
    try {
      res = await fetch(`${BASE_URL}/api/products/excel`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    } catch {
      throw new Error("Network error — check your connection");
    }
    if (!res.ok) {
      let msg = `Download failed (${res.status})`;
      try { msg = (await res.json()).error || msg; } catch {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    const name = (res.headers.get("content-disposition") || "").match(/filename="([^"]+)"/)?.[1] || "products.xlsx";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  /** Upload an edited Excel file: adds new products, updates existing ones. */
  syncExcel: async (file) => {
    const buf = await file.arrayBuffer();
    let bin = "";
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return apiFetch("/api/products/excel", { method: "POST", body: JSON.stringify({ data: btoa(bin) }) });
  },
  /** Per-category and per-brand counts, low/out-of-stock totals, stock value. */
  getStats: () => apiFetch("/api/products/stats"),
  getById: (id) => apiFetch(`/api/products/${id}`),
  create: (body) =>
    apiFetch("/api/products", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    apiFetch(`/api/products/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/api/products/${id}`, { method: "DELETE" }),
  toggle: (id) => apiFetch(`/api/products/${id}/toggle`, { method: "PATCH" }),

  /**
   * Rename / reorder / remove categories. A category's position is the
   * product's category id, so the server remaps products along with it.
   * body: { categories: [...], renames: {old:new}, reassign: {old: newIndex} }
   * Throws with .needsReassign when a removed category still holds products.
   */
  updateCategories: (body) =>
    apiFetch("/api/products/categories", { method: "PUT", body: JSON.stringify(body) }),

  /** body: { brands: [...], renames: {old:new}, reassign: {old: "<brand>"|""} } */
  updateBrands: (body) =>
    apiFetch("/api/products/brands", { method: "PUT", body: JSON.stringify(body) }),

  /** body: { ids: [...], action, value } — see the route for the action list. */
  bulkAction: (body) =>
    apiFetch("/api/products/bulk-action", { method: "POST", body: JSON.stringify(body) }),

  /** body: { order: [{ id, sortOrder }] } */
  reorder: (body) =>
    apiFetch("/api/products/reorder", { method: "POST", body: JSON.stringify(body) }),

  /** body: { rows: [...] } — upserts on sku, then barcode, then name. */
  importRows: (body) =>
    apiFetch("/api/products/import", { method: "POST", body: JSON.stringify(body) }),
};

// Orders
export const ordersAPI = {
  create: (orderData) =>
    apiFetch("/api/orders", { method: "POST", body: JSON.stringify(orderData) }),
  getAll: (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return apiFetch(`/api/orders${query ? `?${query}` : ""}`);
  },
  getToday: () => apiFetch("/api/orders/today"),
  getById: (id) => apiFetch(`/api/orders/${id}`),
  cancel: (id) => apiFetch(`/api/orders/${id}/cancel`, { method: "PATCH" }),
};

// Expenses
export const expensesAPI = {
  getByDate: (date) => apiFetch(`/api/expenses?date=${date}`),
  create: (body) =>
    apiFetch("/api/expenses", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    apiFetch(`/api/expenses/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/api/expenses/${id}`, { method: "DELETE" }),
};

// Reports
export const reportsAPI = {
  salesSummary: () => apiFetch("/api/reports/sales-summary"),
  salesSummaryByDate: (date) => apiFetch(`/api/reports/sales-summary?date=${date}`),
  daily: (date) => apiFetch(`/api/reports/daily?date=${date}`),
};

// Receipts (uses /api/orders endpoints)
export const receiptsAPI = {
  getAll: () => apiFetch("/api/orders?status=completed&limit=500"),
  create: (data) =>
    apiFetch("/api/orders", { method: "POST", body: JSON.stringify(data) }),
  update: (id, body) =>
    apiFetch(`/api/orders/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/api/orders/${id}`, { method: "DELETE" }),
};

// Vouchers
export const vouchersAPI = {
  validate: (code, orderAmount) =>
    apiFetch("/api/vouchers/validate", {
      method: "POST",
      body: JSON.stringify({ code, orderAmount }),
    }),
  getAll: () => apiFetch("/api/vouchers"),
  create: (body) =>
    apiFetch("/api/vouchers", { method: "POST", body: JSON.stringify(body) }),
};

// Menu (uses /api/products endpoints)
export const menuAPI = {
  getAll: () => apiFetch("/api/products?available=true"),
  add: (body) =>
    apiFetch("/api/products", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    apiFetch(`/api/products/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/api/products/${id}`, { method: "DELETE" }),
};

// KOT
export const kotAPI = {
  getActive: () => apiFetch("/api/kot/active"),
  create: (body) => apiFetch("/api/kot", { method: "POST", body: JSON.stringify(body) }),
  updateStatus: (id, body) => apiFetch(`/api/kot/${id}/status`, { method: "PATCH", body: JSON.stringify(body) }),
};

// Tables
export const tablesAPI = {
  getAll: () => apiFetch("/api/tables"),
  create: (body) => apiFetch("/api/tables", { method: "POST", body: JSON.stringify(body) }),
  setup: (body) => apiFetch("/api/tables/setup", { method: "POST", body: JSON.stringify(body) }),
  assign: (id, body) => apiFetch(`/api/tables/${id}/assign`, { method: "PATCH", body: JSON.stringify(body) }),
  release: (id) => apiFetch(`/api/tables/${id}/release`, { method: "PATCH" }),
};

// Customers
export const customersAPI = {
  search: (params) => {
    const q = new URLSearchParams(params).toString();
    return apiFetch(`/api/customers/search?${q}`);
  },
  create: (body) => apiFetch("/api/customers", { method: "POST", body: JSON.stringify(body) }),
  getById: (id) => apiFetch(`/api/customers/${id}`),
};

// Settings
export const settingsAPI = {
  get: () => apiFetch("/api/settings"),
  update: (body) => apiFetch("/api/settings", { method: "PUT", body: JSON.stringify(body) }),
};

// Shifts
export const shiftsAPI = {
  open: (body) => apiFetch("/api/shifts/open", { method: "POST", body: JSON.stringify(body) }),
  close: (body) => apiFetch("/api/shifts/close", { method: "POST", body: JSON.stringify(body) }),
  current: () => apiFetch("/api/shifts/current"),
  history: (params) => {
    const q = new URLSearchParams(params).toString();
    return apiFetch(`/api/shifts/history?${q}`);
  },
};

// Audit
export const auditAPI = {
  getAll: (params) => {
    const q = new URLSearchParams(params).toString();
    return apiFetch(`/api/audit?${q}`);
  },
};

// Receipts (public)
export const digitalReceiptAPI = {
  getPublic: async (orderId) => {
    try {
      const res = await fetch(`${BASE_URL}/api/receipts/${orderId}/public`);
      const json = await res.json();
      return json?.data ?? json;
    } catch {
      throw new Error("Failed to load receipt");
    }
  },
};

// Health
export const healthCheck = async () => {
  try {
    const res = await fetch(`${BASE_URL}/api/health`);
    return await res.json();
  } catch {
    return { status: "unreachable" };
  }
};

// Discounts
export const discountsAPI = {
  create: (body) =>
    apiFetch("/api/discounts", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getAll: () => apiFetch("/api/discounts"),
  getActive: () => apiFetch("/api/discounts/active"),
  getApplicable: (params) => {
    const q = new URLSearchParams(params).toString();
    return apiFetch("/api/discounts/applicable?" + q);
  },
  update: (id, body) =>
    apiFetch("/api/discounts/" + id, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  delete: (id) => apiFetch("/api/discounts/" + id, { method: "DELETE" }),
};

// Stock
export const stockAPI = {
  adjust: (body) =>
    apiFetch("/api/stock/adjust", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** One movement across many products. body: { entries:[{productId,quantity}], type, reason } */
  bulkAdjust: (body) =>
    apiFetch("/api/stock/bulk-adjust", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getLowStock: () => apiFetch("/api/stock/low"),
  getLog: (params) => {
    const q = new URLSearchParams(params).toString();
    return apiFetch("/api/stock/log?" + q);
  },
  getSummary: () => apiFetch("/api/stock/summary"),
};

// Purchases
export const purchasesAPI = {
  create: (body) =>
    apiFetch("/api/purchases", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getAll: (params) => {
    const q = new URLSearchParams(params || {}).toString();
    return apiFetch("/api/purchases?" + q);
  },
  getById: (id) => apiFetch("/api/purchases/" + id),
  update: (id, body) =>
    apiFetch("/api/purchases/" + id, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  delete: (id) => apiFetch("/api/purchases/" + id, { method: "DELETE" }),
};

// Extended Reports
export const reportsExtAPI = {
  hourly: (date) => apiFetch("/api/reports/hourly?date=" + date),
  categoryWise: (s, e) =>
    apiFetch("/api/reports/category-wise?startDate=" + s + "&endDate=" + e),
  productPerformance: (s, e, sort, limit) =>
    apiFetch(
      "/api/reports/product-performance?startDate=" +
        s +
        "&endDate=" +
        e +
        "&sort=" +
        (sort || "qty") +
        "&limit=" +
        (limit || 10)
    ),
  paymentBreakdown: (s, e) =>
    apiFetch("/api/reports/payment-breakdown?startDate=" + s + "&endDate=" + e),
  expenseSummary: (s, e) =>
    apiFetch("/api/reports/expense-summary?startDate=" + s + "&endDate=" + e),
  customerStats: (s, e) =>
    apiFetch("/api/reports/customer-stats?startDate=" + s + "&endDate=" + e),
  comparative: (type) => apiFetch("/api/reports/comparative?type=" + type),
};

// Cash Book
export const cashbookAPI = {
  getToday: () => apiFetch("/api/cashbook/today"),
  getByDate: (date) => apiFetch(`/api/cashbook/${date}`),
  update: (date, body) => apiFetch(`/api/cashbook/${date}`, { method: "PUT", body: JSON.stringify(body) }),
  close: (date, body) => apiFetch(`/api/cashbook/${date}/close`, { method: "POST", body: JSON.stringify(body) }),
  reopen: (date) => apiFetch(`/api/cashbook/${date}/reopen`, { method: "POST" }),
  history: (params) => {
    const q = new URLSearchParams(params || {}).toString();
    return apiFetch(`/api/cashbook/history?${q}`);
  },
};

// Funds
export const fundsAPI = {
  getPots: () => apiFetch("/api/funds/pots"),
  createPot: (body) => apiFetch("/api/funds/pots", { method: "POST", body: JSON.stringify(body) }),
  deletePot: (id) => apiFetch(`/api/funds/pots/${id}`, { method: "DELETE" }),
  deposit: (body) => apiFetch("/api/funds/deposit", { method: "POST", body: JSON.stringify(body) }),
  allocateDaily: (date) => apiFetch("/api/funds/allocate-daily", { method: "POST", body: JSON.stringify({ date }) }),
  payout: (body) => apiFetch("/api/funds/payout", { method: "POST", body: JSON.stringify(body) }),
  transactions: (params) => {
    const q = new URLSearchParams(params || {}).toString();
    return apiFetch(`/api/funds/transactions?${q}`);
  },
  summary: () => apiFetch("/api/funds/summary"),
};
