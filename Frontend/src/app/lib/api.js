/**
 * Karupatti Coffee — Centralized API Client
 * All backend calls go through here.
 */

const BASE_URL = process.env.NEXT_PUBLIC_API_BASE || "http://localhost:5000";

// Base fetch helper
async function apiFetch(endpoint, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };

  const res = await fetch(`${BASE_URL}${endpoint}`, {
    ...options,
    headers,
  });

  const data = await res.json();

  if (!res.ok) {
    throw new Error(data.error || data.message || `API error ${res.status}`);
  }

  return data;
}

// Products
export const productsAPI = {
  getAll: (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return apiFetch(`/api/products${query ? `?${query}` : ""}`);
  },
  getCategories: () => apiFetch("/api/products/categories"),
  getById: (id) => apiFetch(`/api/products/${id}`),
  create: (body) =>
    apiFetch("/api/products", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    apiFetch(`/api/products/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/api/products/${id}`, { method: "DELETE" }),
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
  getByDate: (date) => apiFetch(`/expenses-by-date?date=${date}`),
  create: (body) =>
    apiFetch("/expenses/add", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    apiFetch(`/expenses/update/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/expenses/delete/${id}`, { method: "DELETE" }),
};

// Reports
export const reportsAPI = {
  salesSummary: () => apiFetch("/sales-summary"),
  salesSummaryByDate: (date) => apiFetch(`/sales-summary-by-date?date=${date}`),
  daily: (date) => apiFetch(`/api/reports/daily?date=${date}`),
};

// Receipts (legacy endpoints)
export const receiptsAPI = {
  getAll: () => apiFetch("/receipts"),
  create: (data) =>
    apiFetch("/print", { method: "POST", body: JSON.stringify(data) }),
  update: (id, body) =>
    apiFetch(`/receipts/update/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/receipts/delete/${id}`, { method: "DELETE" }),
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

// Menu (legacy endpoints)
export const menuAPI = {
  getAll: () => apiFetch("/menu/all"),
  add: (body) =>
    apiFetch("/menu/add", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    apiFetch(`/menu/update/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/menu/delete/${id}`, { method: "DELETE" }),
};

// Auth
export const authAPI = {
  verifyPassword: (password) =>
    apiFetch("/admin/verify-password", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
};

// Health
export const healthCheck = () =>
  fetch(`${BASE_URL}/health`).then((r) => r.json());
