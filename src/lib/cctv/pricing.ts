/**
 * Deterministic pricing engine. Uses ONLY approved supplier prices (products.costApproved) and
 * owner-configured pricing rules. AI never produces a price. If any input is missing, pricing
 * refuses with a list of what must be configured.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { pricingRules, products } from "@/db/schema";
import { getSetting } from "@/lib/settings";
import { round2 } from "@/lib/util";

export class PricingError extends Error {
  constructor(public missing: string[]) {
    super(`Pricing cannot be completed: ${missing.join("; ")}`);
  }
}

export async function pricingReadiness() {
  const p = await getSetting("pricing");
  const missing: string[] = [];
  if (p.vatRatePct === null) missing.push("VAT rate (Settings → Pricing)");
  if (p.installCostPerCamera === null) missing.push("Installation cost per camera");
  if (p.cableCostPerMeter === null) missing.push("Cabling cost per meter");
  if (p.mobilizationCost === null) missing.push("Mobilization cost");
  const rules = await db.select().from(pricingRules);
  if (!rules.find((r) => r.category === "INSTALLATION")) missing.push("Markup rule for INSTALLATION");
  const approved = await db.query.products.findMany({ where: (t, { and, eq, isNotNull }) => and(eq(t.costApproved, true), eq(t.active, true), isNotNull(t.supplierCost)) });
  if (approved.length === 0) missing.push("At least one product with an approved supplier price");
  const cats = new Set(approved.map((a) => a.category));
  for (const c of cats) if (!rules.find((r) => r.category === c)) missing.push(`Markup rule for ${c}`);
  return { ok: missing.length === 0, missing };
}

export interface DesignLine {
  productId: string;
  quantity: number;
  purpose?: string;
}

export interface PricedLine {
  kind: "EQUIPMENT" | "INSTALLATION";
  productId: string | null;
  description: string;
  purpose: string;
  quantity: number;
  unit: string;
  unitCost: number;
  unitPrice: number;
  lineCost: number;
  linePrice: number;
}

export async function priceDesign(input: { lines: DesignLine[]; cableMeters: number; discount?: number }) {
  const ready = await pricingReadiness();
  const settings = await getSetting("pricing");
  const missing = [...ready.missing.filter((m) => !m.startsWith("Markup rule for") && !m.startsWith("At least one"))];

  const ids = input.lines.map((l) => l.productId);
  const prods = ids.length ? await db.select().from(products).where(inArray(products.id, ids)) : [];
  const rules = await db.select().from(pricingRules);
  const markup = (cat: string) => rules.find((r) => r.category === cat)?.markupPct;

  const priced: PricedLine[] = [];
  let cameraCount = 0;
  for (const l of input.lines) {
    const p = prods.find((x) => x.id === l.productId);
    if (!p) {
      missing.push(`Unknown product ${l.productId}`);
      continue;
    }
    if (!p.active) missing.push(`${p.sku} is inactive`);
    if (!p.costApproved || p.supplierCost === null) {
      missing.push(`${p.sku} has no approved supplier price`);
      continue;
    }
    const m = markup(p.category);
    if (m === undefined) {
      missing.push(`Markup rule for ${p.category}`);
      continue;
    }
    const qty = Math.max(0, l.quantity);
    const unitPrice = round2(p.supplierCost * (1 + m / 100));
    if (p.category === "CAMERA") cameraCount += qty;
    priced.push({
      kind: "EQUIPMENT",
      productId: p.id,
      description: `${p.brand ? `${p.brand} ` : ""}${p.name}`.trim(),
      purpose: l.purpose ?? "",
      quantity: qty,
      unit: p.unit,
      unitCost: round2(p.supplierCost),
      unitPrice,
      lineCost: round2(p.supplierCost * qty),
      linePrice: round2(unitPrice * qty),
    });
  }
  const instMarkup = markup("INSTALLATION");
  if (instMarkup === undefined) missing.push("Markup rule for INSTALLATION");
  if (missing.length) throw new PricingError([...new Set(missing)]);

  const installationCost = round2(
    cameraCount * settings.installCostPerCamera! + input.cableMeters * settings.cableCostPerMeter! + settings.mobilizationCost!,
  );
  const installationPrice = round2(installationCost * (1 + instMarkup! / 100));
  priced.push({
    kind: "INSTALLATION",
    productId: null,
    description: `Installation, cabling (${input.cableMeters} m), configuration & commissioning`,
    purpose: `${cameraCount} camera point(s)`,
    quantity: 1,
    unit: "lot",
    unitCost: installationCost,
    unitPrice: installationPrice,
    lineCost: installationCost,
    linePrice: installationPrice,
  });

  const equipmentCost = round2(priced.filter((p) => p.kind === "EQUIPMENT").reduce((a, b) => a + b.lineCost, 0));
  const equipmentPrice = round2(priced.filter((p) => p.kind === "EQUIPMENT").reduce((a, b) => a + b.linePrice, 0));
  const discount = round2(Math.max(0, input.discount ?? 0));
  const subtotal = round2(equipmentPrice + installationPrice - discount);
  const vatRate = settings.vatRatePct!;
  const vatAmount = round2(subtotal * (vatRate / 100));
  const total = round2(subtotal + vatAmount);
  const totalCost = round2(equipmentCost + installationCost);
  const grossProfit = round2(subtotal - totalCost);
  const marginPct = subtotal > 0 ? round2((grossProfit / subtotal) * 100) : 0;
  const warnings: string[] = [];
  if (settings.minMarginPct !== null && marginPct < settings.minMarginPct)
    warnings.push(`Margin ${marginPct}% is below the minimum of ${settings.minMarginPct}%`);

  return {
    lines: priced,
    cameraCount,
    equipmentCost,
    equipmentPrice,
    installationCost,
    installationPrice,
    discount,
    subtotal,
    vatRate,
    vatAmount,
    total,
    grossProfit,
    marginPct,
    warnings,
    snapshot: {
      pricedAt: new Date().toISOString(),
      markups: Object.fromEntries(rules.map((r) => [r.category, r.markupPct])),
      installCostPerCamera: settings.installCostPerCamera,
      cableCostPerMeter: settings.cableCostPerMeter,
      mobilizationCost: settings.mobilizationCost,
      vatRatePct: vatRate,
      minMarginPct: settings.minMarginPct,
      warnings,
    },
  };
}
