const { initializeApp, cert } = require("firebase-admin/app");

let firebaseInitialized = false;

try {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (json && json.includes("private_key")) {
    const serviceAccount = JSON.parse(json);
    initializeApp({ credential: cert(serviceAccount) });
    firebaseInitialized = true;
    console.log("Firebase Admin initialized");
  } else {
    console.warn("Firebase Admin not configured — auth features disabled");
  }
} catch (error) {
  console.warn("Firebase Admin init failed:", error.message);
}

module.exports = { firebaseInitialized };
