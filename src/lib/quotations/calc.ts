/**
 * Quotation arithmetic (pure, client-safe). The AI never computes any of these numbers.
 *   unit price  = unit cost × (1 + category markup %)
 *   installation = (cameras × per-camera cost + cable m × per-metre cost + mobilization) × (1 + INSTALLATION markup %)
 *   discount → subtotal → VAT → total; gross profit = subtotal − (equipment cost + installation cost)
 */
export const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

const COUNT_UNITS = new Set(["pc", "pcs", "piece", "pieces", "ea", "each", "unit", "units", "nos", "no", "set", "sets", "lot"]);
const UNIT_ALIASES: Record<string, string> = { m: "m", meter: "m", meters: "m", metre: "m", metres: "m", mtr: "m", mtrs: "m", lm: "m", ft: "ft", feet: "ft", box: "box", boxes: "box", roll: "roll", rolls: "roll" };

export function normUnit(u: string) {
  const k = u.trim().toLowerCase().replace(/\.$/, "");
  if (COUNT_UNITS.has(k)) return k === "set" || k === "sets" ? "set" : k === "lot" ? "lot" : "pc";
  return UNIT_ALIASES[k] ?? k;
}

/** Converts a BOM quantity into the item's selling unit. */
export function convertQuantity(bomQty: number, bomUnit: string, item: { unit: string; packQty: number | null; packUnit: string }) {
  const from = normUnit(bomUnit || "pc");
  const to = normUnit(item.unit || "pc");
  if (from === to) {
    const qty = to === "pc" || to === "set" ? Math.ceil(bomQty - 1e-9) : bomQty;
    return { ok: true as const, quantity: qty, note: qty !== bomQty ? `rounded up to whole ${item.unit}` : "" };
  }
  if (item.packQty && item.packQty > 0 && normUnit(item.packUnit) === from) {
    const qty = Math.ceil(bomQty / item.packQty - 1e-9);
    return { ok: true as const, quantity: qty, note: `${bomQty} ${bomUnit} ÷ ${item.packQty} ${item.packUnit} per ${item.unit} = ${qty} ${item.unit}` };
  }
  return { ok: false as const, quantity: null, note: `BOM is in “${bomUnit}” but the item is sold per “${item.unit}”${item.packQty ? ` (${item.packQty} ${item.packUnit})` : ""} – set the pack size on the item or enter the quantity` };
}

export function priceLine(unitCost: number, markupPct: number, quantity: number) {
  const unitPrice = r2(unitCost * (1 + markupPct / 100));
  return { unitPrice, lineCost: r2(unitCost * quantity), linePrice: r2(unitPrice * quantity) };
}

export interface QuoteSettings {
  vatRatePct: number | null;
  installCostPerCamera: number | null;
  cableCostPerMeter: number | null;
  mobilizationCost: number | null;
  minMarginPct: number | null;
  installationMarkupPct: number | null;
}

export interface TotalsInput {
  lines: { status: string; lineCost: number | null; linePrice: number | null }[];
  cameraCount: number;
  cableMeters: number;
  discount: { type: "NONE" | "PCT" | "AMOUNT"; value: number };
  settings: QuoteSettings;
}

export function quotationTotals(input: TotalsInput) {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const s = input.settings;
  const counted = input.lines.filter((l) => l.status === "PRICED" || l.status === "NEEDS_CONFIRMATION");
  const equipmentCost = r2(counted.reduce((a, l) => a + (l.lineCost ?? 0), 0));
  const equipmentPrice = r2(counted.reduce((a, l) => a + (l.linePrice ?? 0), 0));
  const missing: string[] = [];
  if (s.installCostPerCamera === null) missing.push("installation cost per camera");
  if (s.cableCostPerMeter === null) missing.push("cabling cost per metre");
  if (s.mobilizationCost === null) missing.push("mobilization cost");
  if (s.installationMarkupPct === null) missing.push("INSTALLATION markup");
  if (s.vatRatePct === null) missing.push("VAT rate");
  if (missing.length) blockers.push(`Pricing settings missing: ${missing.join(", ")} (Settings → Pricing / Pricing → Markup rules).`);
  const installationCost = r2(input.cameraCount * (s.installCostPerCamera ?? 0) + input.cableMeters * (s.cableCostPerMeter ?? 0) + (s.mobilizationCost ?? 0));
  const installationPrice = r2(installationCost * (1 + (s.installationMarkupPct ?? 0) / 100));
  const grossBeforeDiscount = r2(equipmentPrice + installationPrice);
  let discountAmount = 0;
  if (input.discount.type === "PCT") discountAmount = r2((grossBeforeDiscount * input.discount.value) / 100);
  if (input.discount.type === "AMOUNT") discountAmount = r2(input.discount.value);
  if (discountAmount > grossBeforeDiscount) blockers.push("The discount is larger than the quotation amount.");
  const subtotal = r2(grossBeforeDiscount - discountAmount);
  const vatRate = s.vatRatePct ?? 0;
  const vatAmount = r2((subtotal * vatRate) / 100);
  const total = r2(subtotal + vatAmount);
  const totalCost = r2(equipmentCost + installationCost);
  const grossProfit = r2(subtotal - totalCost);
  const marginPct = subtotal > 0 ? r2((grossProfit / subtotal) * 100) : 0;
  if (s.minMarginPct !== null && subtotal > 0 && marginPct < s.minMarginPct) warnings.push(`Margin ${marginPct}% is below the minimum of ${s.minMarginPct}%.`);
  if (grossProfit < 0) warnings.push("The quotation is below cost.");
  if (discountAmount > 0) warnings.push(`Discount of ${discountAmount.toLocaleString("en-PH", { minimumFractionDigits: 2 })} applied (${grossBeforeDiscount > 0 ? r2((discountAmount / grossBeforeDiscount) * 100) : 0}%).`);
  return {
    equipmentCost,
    equipmentPrice,
    installationCost,
    installationPrice,
    grossBeforeDiscount,
    discountAmount,
    subtotal,
    vatRate,
    vatAmount,
    total,
    totalCost,
    grossProfit,
    marginPct,
    blockers,
    warnings,
    installationFormula: `(${input.cameraCount} cameras × ${s.installCostPerCamera ?? "?"} + ${input.cableMeters} m × ${s.cableCostPerMeter ?? "?"} + mobilization ${s.mobilizationCost ?? "?"}) × (1 + ${s.installationMarkupPct ?? "?"}%)`,
  };
}

/** Which item categories may satisfy a BOM category. */
export const BOM_TO_ITEM_CATEGORIES: Record<string, string[]> = {
  CAMERA: ["CAMERA"],
  RECORDER: ["RECORDER"],
  STORAGE: ["STORAGE"],
  NETWORK: ["NETWORK"],
  CABLE: ["CABLE"],
  CONDUIT: ["ACCESSORY", "CABLE", "OTHER"],
  CONNECTOR: ["ACCESSORY", "CABLE"],
  POWER: ["POWER"],
  MOUNTING: ["MOUNT", "ACCESSORY"],
  ENCLOSURE: ["MOUNT", "ACCESSORY", "OTHER"],
  ACCESSORY: ["ACCESSORY", "MOUNT", "OTHER"],
  OTHER: ["CAMERA", "RECORDER", "STORAGE", "NETWORK", "POWER", "CABLE", "ACCESSORY", "MOUNT", "DISPLAY", "OTHER"],
};

export const mappingKey = (category: string, description: string) =>
  `${category.toUpperCase()}|${description.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ")}`;

export const LINE_STATUS: Record<string, { label: string; tone: string }> = {
  PRICED: { label: "priced", tone: "ok" },
  NEEDS_CONFIRMATION: { label: "AI match – confirm", tone: "warn" },
  MISSING_PRICE: { label: "missing price", tone: "bad" },
  UNMAPPED: { label: "unmapped", tone: "bad" },
  UNIT_MISMATCH: { label: "unit mismatch", tone: "bad" },
  EXCLUDED: { label: "excluded", tone: "mute" },
  NOTE: { label: "note", tone: "mute" },
};
