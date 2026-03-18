require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const multer = require("multer");

// Firebase Admin init (for auth middleware)
require("./config/firebase");

// Routes
const productRoutes = require("./routes/products");
const orderRoutes = require("./routes/orders");
const expenseRoutes = require("./routes/expenses");
const reportRoutes = require("./routes/reports");
const voucherRoutes = require("./routes/vouchers");

const app = express();
const PORT = process.env.PORT || 5000;
const upload = multer({ storage: multer.memoryStorage() });

// Security & Middleware
app.use(helmet());
app.use(compression());
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));

// CORS
const allowedOrigins = [
  process.env.FRONTEND_URL,
  "http://localhost:3000",
  "http://localhost:3001",
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error(`CORS blocked: ${origin}`));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: { error: "Too many requests, please try again later." },
});
app.use("/api", limiter);

// MongoDB Connection
const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      dbName: process.env.MONGODB_DB_NAME || "karupatti_coffee",
    });
    console.log("MongoDB connected:", mongoose.connection.host);
  } catch (err) {
    console.error("MongoDB connection failed:", err.message);
    process.exit(1);
  }
};

mongoose.connection.on("disconnected", () => {
  console.warn("MongoDB disconnected — retrying...");
});

// API Routes
app.use("/api/products", productRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/vouchers", voucherRoutes);

// ImageKit Auth endpoint
app.get("/api/auth/imagekit", (req, res) => {
  const ImageKit = require("imagekit");
  const imagekit = new ImageKit({
    publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
    privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
    urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT,
  });
  res.json(imagekit.getAuthenticationParameters());
});

// Legacy endpoints (backward compatibility during migration)
app.post("/print", async (req, res) => {
  const Order = require("./models/Order");
  try {
    const data = req.body;
    const now = new Date();

    const newOrder = await Order.create({
      order: (data.order || []).map((item) => ({
        name: item.name,
        price: item.price,
        amount: item.amount,
        notes: item.notes || "",
      })),
      total: data.total,
      discount: data.discount || 0,
      grandTotal: data.grandTotal,
      paymentMethod: data.paymentMethod,
      tableNo: data.tableNo || "01",
      date: now.toISOString().split("T")[0],
      time: now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true }),
    });

    res.json({
      status: "success",
      saved: true,
      id: newOrder._id,
      billNo: newOrder.billNo,
    });
  } catch (err) {
    console.error("Failed to save order:", err);
    res.status(500).json({ error: "Failed to save order" });
  }
});

app.get("/receipts", async (req, res) => {
  const Order = require("./models/Order");
  try {
    const orders = await Order.find({ status: "completed" }).sort({ createdAt: -1 });
    res.json(orders.map((o) => ({ id: o._id, ...o.toObject() })));
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch receipts" });
  }
});

app.delete("/receipts/delete/:id", async (req, res) => {
  const Order = require("./models/Order");
  try {
    await Order.findByIdAndDelete(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete receipt" });
  }
});

app.put("/receipts/update/:id", async (req, res) => {
  const Order = require("./models/Order");
  try {
    await Order.findByIdAndUpdate(req.params.id, req.body);
    res.json({ updated: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to update receipt" });
  }
});

app.get("/sales-summary", async (req, res) => {
  const Order = require("./models/Order");
  const Product = require("./models/Product");
  try {
    const orders = await Order.find({ status: "completed" });
    const products = await Product.find({});
    const productMap = {};
    products.forEach((p) => {
      productMap[p.name] = { price: p.price, purchaseRate: p.purchaseRate || 0 };
    });

    const summaryMap = {};
    for (const order of orders) {
      for (const item of order.order) {
        const key = item.name;
        const product = productMap[key] || {};
        const price = product.price || item.price || 0;
        const purchaseRate = product.purchaseRate || 0;
        const qty = item.amount;
        const totalSales = price * qty;
        const totalCost = purchaseRate * qty;

        if (!summaryMap[key]) {
          summaryMap[key] = {
            name: item.name,
            soldQty: 0,
            price,
            purchaseRate,
            totalSales: 0,
            totalCost: 0,
            profit: 0,
            lastSold: order.createdAt,
          };
        }
        summaryMap[key].soldQty += qty;
        summaryMap[key].totalSales += totalSales;
        summaryMap[key].totalCost += totalCost;
        summaryMap[key].profit += totalSales - totalCost;
        summaryMap[key].lastSold = order.createdAt;
      }
    }
    res.json(Object.values(summaryMap).sort((a, b) => b.soldQty - a.soldQty));
  } catch (err) {
    res.status(500).json({ error: "Internal server error" });
  }
});

app.get("/sales-summary-by-date", async (req, res) => {
  const Order = require("./models/Order");
  const Product = require("./models/Product");
  try {
    const { date } = req.query;
    if (!date) return res.status(400).json({ error: "Missing date parameter" });

    const orders = await Order.find({ date, status: "completed" });
    const products = await Product.find({});
    const productMap = {};
    products.forEach((p) => {
      productMap[p.name] = { price: p.price, purchaseRate: p.purchaseRate || 0 };
    });

    const summaryMap = {};
    for (const order of orders) {
      for (const item of order.order) {
        const key = item.name;
        const product = productMap[key] || {};
        const price = product.price || item.price || 0;
        const purchaseRate = product.purchaseRate || 0;
        const qty = item.amount;
        const totalSales = price * qty;
        const totalCost = purchaseRate * qty;

        if (!summaryMap[key]) {
          summaryMap[key] = {
            name: item.name,
            soldQty: 0,
            price,
            purchaseRate,
            totalSales: 0,
            totalCost: 0,
            profit: 0,
            lastSold: order.createdAt,
          };
        }
        summaryMap[key].soldQty += qty;
        summaryMap[key].totalSales += totalSales;
        summaryMap[key].totalCost += totalCost;
        summaryMap[key].profit += totalSales - totalCost;
        summaryMap[key].lastSold = order.createdAt;
      }
    }
    res.json(Object.values(summaryMap));
  } catch (err) {
    res.status(500).json({ error: "Internal Server Error" });
  }
});

app.get("/expenses-by-date", async (req, res) => {
  const Expense = require("./models/Expense");
  try {
    const { date } = req.query;
    const expenses = await Expense.find({ date });
    res.json(expenses.map((e) => ({ id: e._id, ...e.toObject() })));
  } catch (err) {
    res.status(500).json({ error: "Failed to get expenses" });
  }
});

app.post("/expenses/add", async (req, res) => {
  const Expense = require("./models/Expense");
  try {
    const { category, amount, notes, date, type = "out", method = "Cash" } = req.body;
    if (!category || !amount || !date) {
      return res.status(400).json({ success: false, message: "Missing fields" });
    }
    await Expense.create({
      category,
      amount: parseFloat(amount),
      notes: notes || "",
      type: type.toLowerCase(),
      method,
      date,
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

app.put("/expenses/update/:id", async (req, res) => {
  const Expense = require("./models/Expense");
  try {
    const { type, ...rest } = req.body;
    const updateData = { ...rest };
    if (type) updateData.type = type.toLowerCase();
    await Expense.findByIdAndUpdate(req.params.id, updateData);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

app.delete("/expenses/delete/:id", async (req, res) => {
  const Expense = require("./models/Expense");
  try {
    await Expense.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

app.get("/menu/all", async (req, res) => {
  const Product = require("./models/Product");
  try {
    const products = await Product.find({ isAvailable: true }).sort({ type: 1, name: 1 });
    res.json(products);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch menu" });
  }
});

app.post("/menu/add", async (req, res) => {
  const Product = require("./models/Product");
  try {
    const product = await Product.create(req.body);
    res.json({ success: true, item: product });
  } catch (err) {
    res.status(500).json({ error: "Failed to add menu item" });
  }
});

app.put("/menu/update/:id", async (req, res) => {
  const Product = require("./models/Product");
  try {
    await Product.findByIdAndUpdate(req.params.id, req.body);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to update menu item" });
  }
});

app.delete("/menu/delete/:id", async (req, res) => {
  const Product = require("./models/Product");
  try {
    await Product.findByIdAndDelete(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete menu item" });
  }
});

app.post("/admin/verify-password", (req, res) => {
  const { password } = req.body;
  if (password === process.env.ADMIN_PASSWORD) {
    return res.json({ success: true });
  }
  res.status(401).json({ success: false });
});

// Health Check
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    uptime: process.uptime(),
    db: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    timestamp: new Date().toISOString(),
  });
});

app.get("/", (req, res) => {
  res.json({ message: "Karupatti Coffee API is running" });
});

// 404 Handler
app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error("Server error:", err);
  if (err.message?.includes("CORS")) {
    return res.status(403).json({ error: err.message });
  }
  res.status(500).json({ error: "Internal server error" });
});

// Start
connectDB().then(() => {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV || "development"}`);
  });
});

module.exports = app;
