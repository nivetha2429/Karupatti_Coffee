/**
 * Product master ⇄ Excel.
 * One format for both directions: what you download is exactly what you upload.
 */
const ExcelJS = require("exceljs");

const UNITS = ["pcs", "cup", "plate", "packet", "bottle", "kg", "g", "ltr", "ml"];

/** key, header, width, kind. Order = column order in the sheet. */
const COLUMNS = [
  { key: "name", header: "Product Name *", width: 34, kind: "text" },
  { key: "category", header: "Category *", width: 22, kind: "category" },
  { key: "price", header: "Sell Price *", width: 12, kind: "money" },
  { key: "mrp", header: "MRP", width: 10, kind: "money" },
  { key: "purchaseRate", header: "Cost Price", width: 11, kind: "money" },
  { key: "brand", header: "Brand", width: 16, kind: "brand" },
  { key: "sku", header: "SKU / Code", width: 13, kind: "text" },
  { key: "barcode", header: "Barcode", width: 16, kind: "text" },
  { key: "hsn", header: "HSN", width: 10, kind: "text" },
  { key: "unit", header: "Unit", width: 9, kind: "unit" },
  { key: "trackStock", header: "Track Stock", width: 12, kind: "yesno" },
  { key: "stock", header: "Opening Stock", width: 14, kind: "number" },
  { key: "lowStockAlert", header: "Low Stock Alert", width: 15, kind: "number" },
  { key: "taxRate", header: "GST %", width: 8, kind: "number" },
  { key: "isAvailable", header: "Available", width: 11, kind: "yesno" },
  { key: "favorite", header: "Favourite", width: 11, kind: "yesno" },
  { key: "variants", header: "Variants", width: 26, kind: "text" },
  { key: "description", header: "Description", width: 30, kind: "text" },
  { key: "imageQuery", header: "Photo Search", width: 26, kind: "text" },
  { key: "image", header: "Image", width: 44, kind: "image" },
  { key: "id", header: "Product ID (don't edit)", width: 27, kind: "id" },
];

/** Header text (any case, with or without *) → key. Also accepts the old CSV headers. */
const HEADER_ALIASES = (() => {
  const map = {};
  const norm = (h) => String(h).toLowerCase().replace(/[^a-z0-9%]/g, "");
  for (const c of COLUMNS) map[norm(c.header)] = c.key;
  Object.assign(map, {
    name: "name", productname: "name", item: "name", itemname: "name",
    category: "category", type: "category",
    price: "price", sellprice: "price", sellingprice: "price", rate: "price",
    mrp: "mrp",
    purchaserate: "purchaseRate", costprice: "purchaseRate", cost: "purchaseRate", purchaseprice: "purchaseRate",
    brand: "brand", sku: "sku", skucode: "sku", code: "sku", barcode: "barcode", hsn: "hsn", unit: "unit",
    trackstock: "trackStock", stock: "stock", openingstock: "stock", qty: "stock",
    lowstockalert: "lowStockAlert", taxrate: "taxRate", gst: "taxRate", "gst%": "taxRate",
    isavailable: "isAvailable", available: "isAvailable", favorite: "favorite", favourite: "favorite",
    variants: "variants", description: "description",
    photosearch: "imageQuery", imagequery: "imageQuery", image: "image", imageurl: "image", photo: "image",
    id: "id", productid: "id", productiddontedit: "id",
  });
  return { map, norm };
})();

const yes = (v) => (v ? "Yes" : "No");

function variantsToText(variants) {
  return (variants || []).map((v) => `${v.name}:${v.price}`).join("; ");
}

/** "Half:40; Full:70" → [{name,price}] */
function textToVariants(text) {
  const out = [];
  for (const part of String(text || "").split(/[;\n]+/)) {
    const m = part.match(/^\s*(.+?)\s*[:=-]\s*(\d+(?:\.\d+)?)\s*$/);
    if (m) out.push({ name: m[1].trim(), price: Number(m[2]), sku: "", isAvailable: true });
  }
  return out;
}

/**
 * Build the workbook.
 * products: plain objects with Product fields (type = 1-based category index)
 */
async function buildWorkbook({ products, categories, brands, shopName, imageBase = "" }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Karupatti Coffee POS";
  wb.created = new Date();

  const FONT = { name: "Arial", size: 10 };
  const ws = wb.addWorksheet("Products", { views: [{ state: "frozen", ySplit: 1, xSplit: 1 }] });
  const lists = wb.addWorksheet("Lists");
  const help = wb.addWorksheet("How to use");

  // ---- Lists sheet (dropdown sources) ----
  lists.columns = [
    { header: "Categories", key: "c", width: 26 },
    { header: "Units", key: "u", width: 10 },
    { header: "Yes / No", key: "y", width: 10 },
    { header: "Brands", key: "b", width: 22 },
  ];
  const rowsNeeded = Math.max(categories.length, UNITS.length, 2, brands.length);
  for (let i = 0; i < rowsNeeded; i++) {
    lists.addRow({ c: categories[i] || null, u: UNITS[i] || null, y: ["Yes", "No"][i] || null, b: brands[i] || null });
  }
  lists.columns.forEach((c) => { c.font = FONT; });
  lists.getRow(1).font = { ...FONT, bold: true, color: { argb: "FFFFFFFF" } };
  lists.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF6F4E37" } };

  // ---- Products sheet ----
  ws.columns = COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  const head = ws.getRow(1);
  head.height = 30;
  head.eachCell((cell, col) => {
    const def = COLUMNS[col - 1];
    const required = def.header.includes("*");
    cell.font = { ...FONT, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: def.kind === "id" ? "FF8C8C8C" : required ? "FF4A2F1F" : "FF6F4E37" },
    };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  });

  for (const p of products) {
    ws.addRow({
      name: p.name,
      category: categories[(Number(p.type) || 1) - 1] || "",
      price: Number(p.price) || 0,
      mrp: Number(p.mrp) || 0,
      purchaseRate: Number(p.purchaseRate) || 0,
      brand: p.brand || "",
      sku: p.sku || "",
      barcode: p.barcode || "",
      hsn: p.hsn || "",
      unit: p.unit || "pcs",
      trackStock: yes(p.trackStock),
      stock: Number(p.stock) || 0,
      lowStockAlert: Number(p.lowStockAlert) || 0,
      taxRate: Number(p.taxRate) || 0,
      isAvailable: yes(p.isAvailable !== false),
      favorite: yes(p.favorite),
      variants: variantsToText(p.variants),
      description: p.description || "",
      imageQuery: p.imageQuery || "",
      image: null,
      id: p._id ? String(p._id) : "",
    });
    const url = p.imageUrl ? (p.imageUrl.startsWith("/") ? `${imageBase}${p.imageUrl}` : p.imageUrl) : "";
    if (url) {
      const cell = ws.getRow(ws.rowCount).getCell(COLUMNS.findIndex((c) => c.key === "image") + 1);
      cell.value = /^https?:\/\//.test(url) ? { text: url, hyperlink: url } : url;
    }
  }

  // Formatting + dropdowns on the data rows, plus 500 blank rows ready to type into
  const lastRow = Math.max(ws.rowCount, 1) + 500;
  const catRange = `Lists!$A$2:$A$${Math.max(categories.length + 1, 2)}`;
  const unitRange = `Lists!$B$2:$B$${UNITS.length + 1}`;
  const brandRange = `Lists!$D$2:$D$${Math.max(brands.length + 1, 2)}`;
  COLUMNS.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    const letter = col.letter;
    const range = `${letter}2:${letter}${lastRow}`;
    if (c.kind === "money") col.numFmt = "#,##0.00";
    if (c.kind === "text" || c.kind === "id" || c.kind === "brand" || c.kind === "image") col.numFmt = "@"; // keep barcodes/SKUs as text
    col.font = c.kind === "id" ? { ...FONT, color: { argb: "FF8C8C8C" } }
      : c.kind === "image" ? { ...FONT, color: { argb: "FF1F5FBF" }, underline: true } : FONT;
    if (c.kind === "money" || c.kind === "number") col.alignment = { horizontal: "right" };

    let rule = null;
    if (c.kind === "category") {
      rule = {
        type: "list", allowBlank: true, formulae: [catRange],
        showErrorMessage: true, errorStyle: "warning",
        errorTitle: "New category?", error: "This category is not in the list. It will be created when you sync.",
      };
    } else if (c.kind === "unit") {
      rule = { type: "list", allowBlank: true, formulae: [unitRange], showErrorMessage: true, error: "Pick a unit from the list" };
    } else if (c.kind === "yesno") {
      rule = { type: "list", allowBlank: true, formulae: ['"Yes,No"'], showErrorMessage: true, error: "Yes or No" };
    } else if (c.kind === "brand" && brands.length) {
      rule = { type: "list", allowBlank: true, formulae: [brandRange], showErrorMessage: true, errorStyle: "information", error: "New brand — it will be added when you sync." };
    } else if (c.kind === "money" || c.kind === "number") {
      rule = { type: "decimal", operator: "greaterThanOrEqual", allowBlank: true, formulae: [0], showErrorMessage: true, error: "Enter a number (0 or more)" };
    }
    if (rule) ws.dataValidations.add(range, rule);
  });
  // Header row keeps its own look over the column styles
  ws.getRow(1).eachCell((cell) => {
    cell.style = {
      ...cell.style,
      numFmt: "General",
      font: { ...FONT, bold: true, color: { argb: "FFFFFFFF" } },
      alignment: { vertical: "middle", horizontal: "center", wrapText: true },
    };
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };

  // ---- How to use (Tamil) ----
  help.getColumn(1).width = 34;
  const lines = [
    [`${shopName || "Karupatti Coffee"} — Product Excel`, { bold: true, size: 14 }],
    [""],
    ["இந்த Excel-ஐ எப்படிப் பயன்படுத்துவது", { bold: true, size: 12 }],
    ["1. 'Products' தாளில் ஒவ்வொரு வரியும் ஒரு பொருள். * குறியிட்ட நெடுவரிசைகள் (பெயர், வகை, விற்பனை விலை) கட்டாயம்."],
    ["2. புதிய பொருள் சேர்க்க: கடைசி வரிக்குக் கீழே ஒரு புதிய வரியில் விவரங்களை நிரப்புங்கள். 'Product ID' நெடுவரிசையை காலியாக விடுங்கள்."],
    ["3. ஏற்கனவே உள்ள பொருளை மாற்ற: அந்த வரியிலேயே விலை / பெயர் போன்றவற்றை மாற்றுங்கள். 'Product ID'-ஐ மட்டும் மாற்ற வேண்டாம்."],
    ["4. Category: பட்டியலில் இருந்து தேர்ந்தெடுங்கள். புதிய பெயர் எழுதினால், Sync செய்யும்போது அந்த வகை தானாக உருவாகும்."],
    ["5. Variants: 'Half:40; Full:70' என்ற வடிவில் எழுதுங்கள் (பெயர்:விலை, அரைப்புள்ளியால் பிரிக்கவும்)."],
    ["6. Opening Stock: புதிய பொருளுக்கு மட்டுமே பயன்படும். ஏற்கனவே உள்ள பொருளின் stock-ஐ POS-இல் உள்ள Stock பகுதியில் மாற்றுங்கள் — விற்பனை கணக்கு தவறாமல் இருக்க."],
    ["7. படம் (Image): காலியாக விட்டால், Sync செய்த பிறகு POS தானாக இணையத்திலிருந்து படம் எடுத்து database-இல் சேமிக்கும். 'Photo Search'-இல் ஆங்கிலச் சொற்கள் (எ.கா. 'jaggery tea') கொடுத்தால் சரியான படம் கிடைக்கும்."],
    ["   உங்களிடம் படத்தின் link இருந்தால் 'Image' நெடுவரிசையில் ஒட்டுங்கள் — Sync செய்யும்போது அந்தப் படம் database-இல் சேமிக்கப்படும். Image-ஐ காலியாக்கினால் பழைய படம் நீங்காது."],
    ["   SKU / Code: காலியாக விட்டால் POS தானாக code கொடுக்கும் (எ.கா. TEA-019). HSN: கடையில் தயாரிப்பவை = 996331 (உணவக சேவை); வாங்கி விற்கும் பொருட்களுக்கு அதன் HSN. GST % மாற்றும் முன் உங்கள் ஆடிட்டரிடம் உறுதி செய்யுங்கள்."],
    ["8. பொருளை நீக்க வேண்டுமா? இந்த Excel-இல் வரியை அழித்தால் POS-இல் நீங்காது. 'Available' = No என வைக்கவும், அல்லது POS-இல் நீக்கவும்."],
    [""],
    ["POS-இல் Sync செய்வது", { bold: true, size: 12 }],
    ["Inventory → Products → 'Sync from Excel' → இந்தக் கோப்பைத் தேர்ந்தெடுங்கள். சேர்த்தவை / மாற்றியவை / தவிர்த்த வரிகள் திரையில் காட்டப்படும்."],
    ["அடுத்த முறை திருத்துவதற்கு முன், POS-இல் 'Download Excel' அழுத்தி சமீபத்திய கோப்பைப் பெறுங்கள்."],
    [""],
    ["மாதிரி வரி (Products தாளில் இப்படி நிரப்புங்கள் — இந்த வரி இறக்குமதி ஆகாது)", { bold: true, size: 12 }],
  ];
  lines.forEach(([text, font]) => {
    const r = help.addRow([text]);
    r.getCell(1).alignment = { wrapText: false, vertical: "top" };
    r.getCell(1).font = { ...FONT, ...(font || {}) };
  });
  // Example row, laid out like the Products sheet
  const exHead = help.addRow(COLUMNS.map((c) => c.header));
  const ex = help.addRow([
    "Filter Coffee 90ml", categories[1] || categories[0] || "Coffee", 20, 25, 9, "", "COF-015", "", "996331", "cup",
    "No", 0, 0, 0, "Yes", "Yes", "Small:20; Large:30", "Kumbakonam style", "south indian filter coffee", "(empty = auto photo)", "(leave empty for new)",
  ]);
  exHead.eachCell((cell) => {
    cell.font = { ...FONT, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF6F4E37" } };
    cell.alignment = { wrapText: true, vertical: "middle", horizontal: "center" };
  });
  ex.eachCell((cell) => { cell.font = { ...FONT, italic: true }; });
  COLUMNS.forEach((c, i) => { if (i > 0) help.getColumn(i + 1).width = c.width; });

  return wb;
}

function cellText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if (v instanceof Date) return v.toISOString();
    if ("result" in v) return cellText(v.result);
    if ("text" in v) return cellText(v.text);
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join("");
    return "";
  }
  return String(v).trim();
}

/**
 * Read an uploaded workbook → { rows: [{ rowNumber, ...rawFields }] }
 * Uses the "Products" sheet if present, else the first sheet.
 */
async function readWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.getWorksheet("Products") || wb.worksheets[0];
  if (!ws) throw Object.assign(new Error("The file has no sheets"), { statusCode: 400 });

  const keys = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => {
    keys[col] = HEADER_ALIASES.map[HEADER_ALIASES.norm(cellText(cell.value))] || null;
  });
  if (!keys.includes("name") || !keys.includes("price")) {
    throw Object.assign(new Error("Header row must have at least 'Product Name' and 'Sell Price' columns"), { statusCode: 400 });
  }

  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const rec = { rowNumber };
    let any = false;
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const key = keys[col];
      if (!key) return;
      const t = cellText(cell.value);
      if (t !== "") any = true;
      rec[key] = t;
    });
    if (any) rows.push(rec);
  });
  rows.columns = new Set(keys.filter(Boolean)); // which columns the sheet actually has
  return rows;
}

module.exports = { buildWorkbook, readWorkbook, textToVariants, variantsToText, UNITS, COLUMNS };
