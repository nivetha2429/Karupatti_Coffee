const admin = require("firebase-admin");
const { firebaseInitialized } = require("../config/firebase");

// Verify Firebase ID token (skips if Firebase not configured)
async function verifyToken(req, res, next) {
  if (!firebaseInitialized) {
    // Firebase not configured — allow all requests (dev mode)
    return next();
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "No token provided" });
  }

  const token = authHeader.split("Bearer ")[1];
  try {
    const decoded = await admin.auth().verifyIdToken(token);
    req.user = decoded;
    next();
  } catch (err) {
    console.error("Token verification failed:", err.message);
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}

// Optional auth - attaches user if token exists, continues anyway
async function optionalAuth(req, res, next) {
  if (!firebaseInitialized) return next();

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.split("Bearer ")[1];
    try {
      const decoded = await admin.auth().verifyIdToken(token);
      req.user = decoded;
    } catch (err) {
      // Token invalid, continue without user
    }
  }
  next();
}

module.exports = { verifyToken, optionalAuth };
