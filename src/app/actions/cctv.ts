"use server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { pricingRules, products } from "@/db/schema";
import { requirePermission } from "@/lib/auth";
import { audit } from "@/lib/security";
import { PRODUCT_CATEGORIES } from "@/lib/constants";
import { bool, num, run, str } from "./helpers";

export async function saveProductAction(fd: FormData) {
  const user = await requirePermission("pricing.manage");
  await run("/cctv/catalog", async () => {
    const id = str(fd, "productId");
    const category = str(fd, "category");
    if (!PRODUCT_CATEGORIES.includes(category as never)) throw new Error("Choose a category");
    if (!str(fd, "sku") || !str(fd, "name")) throw new Error("SKU and name are required");
    const cost = num(fd, "supplierCost");
    const values = {
      sku: str(fd, "sku"),
      name: str(fd, "name"),
      category,
      brand: str(fd, "brand"),
      specs: str(fd, "specs"),
      unit: str(fd, "unit") || "pc",
      supplierName: str(fd, "supplierName"),
      supplierCost: cost,
      active: bool(fd, "active"),
    };
    if (id) {
      const existing = await db.query.products.findFirst({ where: eq(products.id, id) });
      if (!existing) throw new Error("Product not found");
      // Prices saved by the owner (pricing.manage) take effect immediately for new quotations.
      // Issued quotations keep their own price snapshot.
      const priceChanged = existing.supplierCost !== cost;
      await db
        .update(products)
        .set({ ...values, ...(priceChanged ? { costApproved: cost !== null, costApprovedAt: cost !== null ? new Date() : null, costApprovedBy: cost !== null ? user.email : null } : {}) })
        .where(eq(products.id, id));
      if (priceChanged) await audit({ actorType: "USER", actorId: user.id, actorLabel: user.email, action: "pricing.price_update", entityType: "product", entityId: id, detail: { sku: values.sku, from: existing.supplierCost, to: cost } });
      return priceChanged ? "Saved – the new price applies to new quotations" : "Product saved";
    }
    const [created] = await db
      .insert(products)
      .values({ ...values, costApproved: cost !== null, costApprovedAt: cost !== null ? new Date() : null, costApprovedBy: cost !== null ? user.email : null })
      .returning();
    await audit({ actorType: "USER", actorId: user.id, actorLabel: user.email, action: "pricing.item_create", entityType: "product", entityId: created.id, detail: { sku: values.sku, cost } });
    return "Product added";
  });
}

export async function approvePriceAction(fd: FormData) {
  const owner = await requirePermission("pricing.manage");
  await run("/cctv/catalog", async () => {
    const id = str(fd, "productId");
    const p = await db.query.products.findFirst({ where: eq(products.id, id) });
    if (!p || p.supplierCost === null) throw new Error("Product has no supplier price");
    await db.update(products).set({ costApproved: true, costApprovedAt: new Date(), costApprovedBy: owner.email }).where(eq(products.id, id));
    await audit({ actorType: "USER", actorId: owner.id, actorLabel: owner.email, action: "pricing.price_confirm", entityType: "product", entityId: p.id, detail: { sku: p.sku, cost: p.supplierCost } });
    return `${p.sku} supplier price approved`;
  });
}

/** CSV: sku,name,category,brand,specs,unit,supplier,supplierCost */
export async function importProductsAction(fd: FormData) {
  const user = await requirePermission("pricing.manage");
  await run("/cctv/catalog", async () => {
    const lines = str(fd, "csv").split(/\r?\n/).filter((l) => l.trim());
    if (lines[0]?.toLowerCase().startsWith("sku")) lines.shift();
    let added = 0;
    let updated = 0;
    for (const line of lines) {
      const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g)?.map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"').trim()) ?? [];
      const [sku, name, category, brand, specs, unit, supplier, cost] = cells;
      if (!sku || !name) continue;
      const cat = (category || "OTHER").toUpperCase();
      if (!PRODUCT_CATEGORIES.includes(cat as never)) throw new Error(`Invalid category "${category}" for ${sku}`);
      const supplierCost = cost ? Number(cost.replace(/[^\d.]/g, "")) : null;
      const existing = await db.query.products.findFirst({ where: eq(products.sku, sku) });
      const values = { name, category: cat, brand: brand ?? "", specs: specs ?? "", unit: unit || "pc", supplierName: supplier ?? "", supplierCost: supplierCost && Number.isFinite(supplierCost) ? supplierCost : null };
      if (existing) {
        await db.update(products).set({ ...values, costApproved: values.supplierCost !== null, costApprovedAt: new Date(), costApprovedBy: user.email }).where(eq(products.id, existing.id));
        updated++;
      } else {
        await db.insert(products).values({ sku, ...values, costApproved: values.supplierCost !== null, costApprovedAt: new Date(), costApprovedBy: user.email });
        added++;
      }
    }
    await audit({ actorType: "USER", actorId: user.id, actorLabel: user.email, action: "pricing.import", detail: { added, updated } });
    return `${added} added, ${updated} updated. Saved prices apply to new quotations.`;
  });
}

export async function saveRuleAction(fd: FormData) {
  const user = await requirePermission("pricing.manage");
  await run("/cctv/catalog", async () => {
    const category = str(fd, "category");
    const markup = num(fd, "markupPct");
    if (!category || markup === null) throw new Error("Category and markup are required");
    if (markup < 0 || markup > 500) throw new Error("Markup must be between 0 and 500%");
    await db.insert(pricingRules).values({ category, markupPct: markup }).onConflictDoUpdate({ target: pricingRules.category, set: { markupPct: markup } });
    await audit({ actorType: "USER", actorId: user.id, actorLabel: user.email, action: "pricing.markup_update", detail: { category, markup } });
    return `Markup for ${category} set to ${markup}%`;
  });
}


