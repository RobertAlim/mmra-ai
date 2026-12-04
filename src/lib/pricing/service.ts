/**
 * Item master, suppliers, supplier prices and price history (Phase 5).
 *
 *  - `products` is the item master. `products.supplierCost` is the *effective* unit cost used by the pricing
 *    engine; it only changes through an owner action (pricing.manage) and every change is written to
 *    item_price_history.
 *  - Supplier prices are versioned: changing one archives the previous row. Entering supplier prices needs
 *    suppliers.manage; choosing which price an item uses needs pricing.manage. Nothing is chosen automatically.
 *  - Quotations keep their own price snapshot, so later changes never alter issued documents.
 */
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { itemPriceHistory, pricingRules, products, supplierPrices, suppliers } from "@/db/schema";
import type { SessionUser } from "@/lib/auth";
import { PRODUCT_CATEGORIES } from "@/lib/constants";
import { audit } from "@/lib/security";
import { getSetting } from "@/lib/settings";

export type PriceUser = Pick<SessionUser, "id" | "name" | "permissions">;
const has = (u: PriceUser, p: string) => u.permissions.includes(p as never);
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Db = typeof db | Tx;

export class PricingDataError extends Error {}

function need(u: PriceUser, p: "pricing.manage" | "suppliers.manage") {
  if (!has(u, p)) throw new PricingDataError(p === "pricing.manage" ? "Only the owner can change item prices." : "You cannot manage supplier prices.");
}

/** Today as YYYY-MM-DD in the company timezone. */
export async function today() {
  const { timezone } = await getSetting("company");
  return new Date().toLocaleDateString("en-CA", { timeZone: timezone });
}
export const isExpired = (validUntil: string, todayStr: string) => !!validUntil && validUntil < todayStr;

async function history(dbx: Db, row: Omit<typeof itemPriceHistory.$inferInsert, "id" | "createdAt">) {
  await dbx.insert(itemPriceHistory).values(row);
}

/** Sets the effective cost of an item (owner action) and records it. */
async function applyEffectiveCost(
  dbx: Db,
  user: PriceUser,
  item: typeof products.$inferSelect,
  next: { cost: number | null; source: "" | "STANDARD" | "SUPPLIER"; supplierPriceId: string | null; supplierId?: string | null; detail: string },
) {
  await dbx
    .update(products)
    .set({
      supplierCost: next.cost,
      costApproved: next.cost !== null,
      costApprovedAt: next.cost !== null ? new Date() : null,
      costApprovedBy: next.cost !== null ? user.name : null,
      priceSource: next.source,
      selectedSupplierPriceId: next.supplierPriceId,
      selectionOutdated: false,
    })
    .where(eq(products.id, item.id));
  if (item.supplierCost !== next.cost || item.priceSource !== next.source || item.selectedSupplierPriceId !== next.supplierPriceId) {
    await history(dbx, { productId: item.id, kind: "EFFECTIVE_COST", supplierId: next.supplierId ?? null, oldValue: item.supplierCost, newValue: next.cost, detail: next.detail, userId: user.id, userLabel: user.name });
  }
}

// ───────────────────────── Items ─────────────────────────

export const ItemRowSchema = z.object({
  id: z.string().uuid().optional().nullable(),
  sku: z.string().trim().min(1, "SKU is required").max(60),
  name: z.string().trim().min(1, "Name is required").max(200),
  category: z.enum(PRODUCT_CATEGORIES),
  brand: z.string().trim().max(100).default(""),
  specs: z.string().max(2000).default(""),
  unit: z.string().trim().min(1).max(20).default("pc"),
  standardCost: z.number().finite().min(0).max(100_000_000).nullable().default(null),
  notes: z.string().max(1000).default(""),
  active: z.boolean().default(true),
  /** Pack content for quotation unit conversion, e.g. 305 "m" in one "box". */
  packQty: z.number().finite().positive().max(1_000_000).nullable().default(null),
  packUnit: z.string().trim().max(20).default(""),
});
export type ItemRow = z.infer<typeof ItemRowSchema>;

export async function listItems(f: { q?: string; category?: string; filter?: string } = {}) {
  const where: (SQL | undefined)[] = [isNull(products.deletedAt)];
  if (f.category) where.push(eq(products.category, f.category));
  if (f.q) {
    const q = `%${f.q.replace(/[%_]/g, "")}%`;
    where.push(or(ilike(products.sku, q), ilike(products.name, q), ilike(products.brand, q)));
  }
  if (f.filter === "no-price") where.push(or(isNull(products.supplierCost), eq(products.costApproved, false)));
  if (f.filter === "outdated") where.push(eq(products.selectionOutdated, true));
  if (f.filter === "inactive") where.push(eq(products.active, false));
  else if (f.filter !== "all") where.push(eq(products.active, true));
  return db.query.products.findMany({ where: and(...where), orderBy: [asc(products.category), asc(products.name)], limit: 2000 });
}

/** Saves rows from the items grid. Creates new items, updates changed ones, records every price change. */
export async function saveItems(user: PriceUser, rawRows: unknown) {
  need(user, "pricing.manage");
  const parsed = z.array(ItemRowSchema).max(1000).safeParse(rawRows);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new PricingDataError(`Row ${Number(i.path[0]) + 1}${i.path[1] ? ` (${String(i.path[1])})` : ""}: ${i.message}`);
  }
  const rows = parsed.data;
  const skus = rows.map((r) => r.sku.toLowerCase());
  const dup = skus.find((s, i) => skus.indexOf(s) !== i);
  if (dup) throw new PricingDataError(`SKU “${dup}” appears more than once.`);
  let created = 0;
  let updated = 0;
  let priceChanges = 0;
  await db.transaction(async (tx) => {
    for (const r of rows) {
      const clash = await tx.query.products.findFirst({ where: and(sql`lower(${products.sku}) = ${r.sku.toLowerCase()}`, r.id ? ne(products.id, r.id) : undefined) });
      if (clash) throw new PricingDataError(`SKU “${r.sku}” is already used by ${clash.name}.`);
      if ((r.packQty === null) !== (r.packUnit === "")) throw new PricingDataError(`${r.sku}: give both the pack quantity and its unit (e.g. 305 m), or neither.`);
      const values = { sku: r.sku, name: r.name, category: r.category, brand: r.brand, specs: r.specs, unit: r.unit, notes: r.notes, active: r.active, standardCost: r.standardCost, packQty: r.packQty, packUnit: r.packUnit };
      if (!r.id) {
        const [item] = await tx.insert(products).values(values).returning();
        created++;
        if (r.standardCost !== null) {
          await history(tx, { productId: item.id, kind: "STANDARD_COST", oldValue: null, newValue: r.standardCost, detail: "Item created", userId: user.id, userLabel: user.name });
          // The owner's standard cost is the item's price until a supplier price is chosen.
          await applyEffectiveCost(tx, user, item, { cost: r.standardCost, source: "STANDARD", supplierPriceId: null, detail: "Standard cost set by owner" });
          priceChanges++;
        }
        continue;
      }
      const item = await tx.query.products.findFirst({ where: eq(products.id, r.id) });
      if (!item || item.deletedAt) throw new PricingDataError(`Item ${r.sku} no longer exists – reload the grid.`);
      const changed = (Object.keys(values) as (keyof typeof values)[]).some((k) => (item as Record<string, unknown>)[k] !== values[k]);
      if (!changed) continue;
      await tx.update(products).set(values).where(eq(products.id, item.id));
      updated++;
      if (item.standardCost !== r.standardCost) {
        priceChanges++;
        await history(tx, { productId: item.id, kind: "STANDARD_COST", oldValue: item.standardCost, newValue: r.standardCost, detail: "Edited in items grid", userId: user.id, userLabel: user.name });
        if (item.priceSource === "STANDARD" || (item.priceSource === "" && r.standardCost !== null)) {
          await applyEffectiveCost(tx, user, { ...item, ...values }, { cost: r.standardCost, source: r.standardCost === null ? "" : "STANDARD", supplierPriceId: null, detail: "Standard cost changed by owner" });
        }
      }
    }
  });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "pricing.items_save", detail: { created, updated, priceChanges } });
  return { created, updated, priceChanges };
}

export async function archiveItem(user: PriceUser, productId: string, restore = false) {
  need(user, "pricing.manage");
  await db.update(products).set({ deletedAt: restore ? null : new Date(), active: restore }).where(eq(products.id, productId));
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: restore ? "pricing.item_restore" : "pricing.item_archive", entityType: "product", entityId: productId });
}

// ───────────────────────── Selection ─────────────────────────

export async function selectPrice(user: PriceUser, productId: string, choice: { source: "STANDARD" } | { source: "SUPPLIER"; supplierPriceId: string } | { source: "NONE" }) {
  need(user, "pricing.manage");
  const item = await db.query.products.findFirst({ where: eq(products.id, productId) });
  if (!item || item.deletedAt) throw new PricingDataError("Item not found");
  if (choice.source === "NONE") {
    await applyEffectiveCost(db, user, item, { cost: null, source: "", supplierPriceId: null, detail: "Price cleared by owner" });
    await history(db, { productId, kind: "SELECTION", detail: "No price selected", userId: user.id, userLabel: user.name });
    return;
  }
  if (choice.source === "STANDARD") {
    if (item.standardCost === null) throw new PricingDataError("This item has no standard cost.");
    await applyEffectiveCost(db, user, item, { cost: item.standardCost, source: "STANDARD", supplierPriceId: null, detail: "Owner selected the standard cost" });
    await history(db, { productId, kind: "SELECTION", newValue: item.standardCost, detail: "Standard cost selected", userId: user.id, userLabel: user.name });
    return;
  }
  const sp = await db.query.supplierPrices.findFirst({ where: eq(supplierPrices.id, choice.supplierPriceId), with: { supplier: true } });
  if (!sp || sp.productId !== productId || sp.status !== "ACTIVE") throw new PricingDataError("That supplier price is no longer current.");
  if (!sp.supplier.active || sp.supplier.deletedAt) throw new PricingDataError(`${sp.supplier.name} is inactive.`);
  const expired = isExpired(sp.validUntil, await today());
  await applyEffectiveCost(db, user, item, { cost: sp.unitCost, source: "SUPPLIER", supplierPriceId: sp.id, supplierId: sp.supplierId, detail: `Owner selected ${sp.supplier.name}${sp.quoteRef ? ` (quote ${sp.quoteRef})` : ""}${expired ? " – quote validity has passed" : ""}` });
  await history(db, { productId, kind: "SELECTION", supplierId: sp.supplierId, newValue: sp.unitCost, detail: `${sp.supplier.name} selected`, userId: user.id, userLabel: user.name });
}

/** Explicit owner action: for each item, select the lowest current, unexpired price from an active supplier. */
export async function selectLowest(user: PriceUser, productIds: string[]) {
  need(user, "pricing.manage");
  const t = await today();
  let selected = 0;
  const skipped: string[] = [];
  for (const id of productIds.slice(0, 1000)) {
    const item = await db.query.products.findFirst({ where: eq(products.id, id) });
    if (!item || item.deletedAt) continue;
    const prices = (await db.query.supplierPrices.findMany({ where: and(eq(supplierPrices.productId, id), eq(supplierPrices.status, "ACTIVE")), with: { supplier: true } }))
      .filter((p) => p.supplier.active && !p.supplier.deletedAt && !isExpired(p.validUntil, t))
      .sort((a, b) => a.unitCost - b.unitCost);
    if (!prices.length) {
      skipped.push(`${item.sku}: no valid supplier price`);
      continue;
    }
    if (item.selectedSupplierPriceId === prices[0].id && !item.selectionOutdated) continue;
    await selectPrice(user, id, { source: "SUPPLIER", supplierPriceId: prices[0].id });
    selected++;
  }
  return { selected, skipped };
}

// ───────────────────────── Suppliers ─────────────────────────

export const SupplierSchema = z.object({
  name: z.string().trim().min(2, "Supplier name is required").max(200),
  contactPerson: z.string().trim().max(200).default(""),
  phone: z.string().trim().max(60).default(""),
  email: z.union([z.literal(""), z.string().trim().email("Email is not valid")]).default(""),
  address: z.string().trim().max(500).default(""),
  tin: z.string().trim().max(40).default(""),
  paymentTerms: z.string().trim().max(200).default(""),
  leadTimeDays: z.number().int().min(0).max(365).nullable().default(null),
  notes: z.string().max(2000).default(""),
});

export async function saveSupplier(user: PriceUser, id: string | null, raw: unknown) {
  need(user, "suppliers.manage");
  const parsed = SupplierSchema.safeParse(raw);
  if (!parsed.success) throw new PricingDataError(parsed.error.issues[0].message);
  const v = parsed.data;
  const clash = await db.query.suppliers.findFirst({ where: and(sql`lower(${suppliers.name}) = ${v.name.toLowerCase()}`, id ? ne(suppliers.id, id) : undefined) });
  if (clash) throw new PricingDataError(`A supplier named “${clash.name}” already exists.`);
  if (id) {
    await db.update(suppliers).set(v).where(eq(suppliers.id, id));
    await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "supplier.update", entityType: "supplier", entityId: id });
    return id;
  }
  const [s] = await db.insert(suppliers).values(v).returning();
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "supplier.create", entityType: "supplier", entityId: s.id });
  return s.id;
}

/** Archiving a supplier keeps its price history; items using its prices are flagged for re-selection. */
export async function setSupplierArchived(user: PriceUser, id: string, archived: boolean) {
  need(user, "suppliers.manage");
  await db.update(suppliers).set({ active: !archived, deletedAt: archived ? new Date() : null }).where(eq(suppliers.id, id));
  if (archived) {
    const used = await db.select({ id: supplierPrices.id }).from(supplierPrices).where(eq(supplierPrices.supplierId, id));
    if (used.length) await db.update(products).set({ selectionOutdated: true }).where(inArray(products.selectedSupplierPriceId, used.map((u) => u.id)));
  }
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: archived ? "supplier.archive" : "supplier.restore", entityType: "supplier", entityId: id });
}

export async function listSuppliers(includeArchived = false) {
  const rows = await db.query.suppliers.findMany({ where: includeArchived ? undefined : isNull(suppliers.deletedAt), orderBy: asc(suppliers.name) });
  const counts = await db
    .select({ supplierId: supplierPrices.supplierId, n: sql<number>`count(*)`.mapWith(Number) })
    .from(supplierPrices)
    .where(eq(supplierPrices.status, "ACTIVE"))
    .groupBy(supplierPrices.supplierId);
  return rows.map((s) => ({ ...s, prices: counts.find((c) => c.supplierId === s.id)?.n ?? 0 }));
}

// ───────────────────────── Supplier prices ─────────────────────────

export const SupplierPriceSchema = z.object({
  productId: z.string().uuid(),
  supplierId: z.string().uuid(),
  unitCost: z.number().finite().min(0).max(100_000_000),
  minQty: z.number().finite().positive().nullable().default(null),
  leadTimeDays: z.number().int().min(0).max(365).nullable().default(null),
  validUntil: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Valid-until must be YYYY-MM-DD").default(""),
  quoteRef: z.string().trim().max(100).default(""),
  notes: z.string().max(1000).default(""),
});
export type SupplierPriceInput = z.input<typeof SupplierPriceSchema>;

/** Records a supplier's price for an item. A change archives the previous price (history is never lost). */
export async function upsertSupplierPrice(user: PriceUser, raw: SupplierPriceInput, dbx: Db = db) {
  need(user, "suppliers.manage");
  const parsed = SupplierPriceSchema.safeParse(raw);
  if (!parsed.success) throw new PricingDataError(parsed.error.issues[0].message);
  const v = parsed.data;
  const [item, supplier] = await Promise.all([dbx.query.products.findFirst({ where: eq(products.id, v.productId) }), dbx.query.suppliers.findFirst({ where: eq(suppliers.id, v.supplierId) })]);
  if (!item || item.deletedAt) throw new PricingDataError("Item not found");
  if (!supplier || supplier.deletedAt) throw new PricingDataError("Supplier not found");
  const current = await dbx.query.supplierPrices.findFirst({ where: and(eq(supplierPrices.productId, v.productId), eq(supplierPrices.supplierId, v.supplierId), eq(supplierPrices.status, "ACTIVE")) });
  if (current && current.unitCost === v.unitCost && current.minQty === v.minQty && current.leadTimeDays === v.leadTimeDays && current.validUntil === v.validUntil && current.quoteRef === v.quoteRef && current.notes === v.notes) {
    return { id: current.id, changed: false };
  }
  if (current) await dbx.update(supplierPrices).set({ status: "ARCHIVED", archivedAt: new Date() }).where(eq(supplierPrices.id, current.id));
  const [row] = await dbx.insert(supplierPrices).values({ ...v, createdById: user.id }).returning();
  if (!current || current.unitCost !== v.unitCost) {
    await history(dbx, { productId: v.productId, kind: "SUPPLIER_PRICE", supplierId: v.supplierId, oldValue: current?.unitCost ?? null, newValue: v.unitCost, detail: `${supplier.name}${v.quoteRef ? ` quote ${v.quoteRef}` : ""}${v.validUntil ? `, valid until ${v.validUntil}` : ""}`, userId: user.id, userLabel: user.name });
  }
  // If the item was using the old row of this supplier: the owner's own update applies immediately, otherwise flag it.
  if (current && item.selectedSupplierPriceId === current.id) {
    if (has(user, "pricing.manage")) {
      await applyEffectiveCost(dbx, user, item, { cost: v.unitCost, source: "SUPPLIER", supplierPriceId: row.id, supplierId: v.supplierId, detail: `${supplier.name} price updated by owner` });
    } else {
      await dbx.update(products).set({ selectionOutdated: true }).where(eq(products.id, item.id));
    }
  }
  return { id: row.id, changed: true };
}

export async function removeSupplierPrice(user: PriceUser, supplierPriceId: string) {
  need(user, "suppliers.manage");
  const sp = await db.query.supplierPrices.findFirst({ where: eq(supplierPrices.id, supplierPriceId), with: { supplier: true } });
  if (!sp || sp.status !== "ACTIVE") throw new PricingDataError("Supplier price not found");
  await db.update(supplierPrices).set({ status: "ARCHIVED", archivedAt: new Date() }).where(eq(supplierPrices.id, sp.id));
  await db.update(products).set({ selectionOutdated: true }).where(eq(products.selectedSupplierPriceId, sp.id));
  await history(db, { productId: sp.productId, kind: "SUPPLIER_PRICE", supplierId: sp.supplierId, oldValue: sp.unitCost, newValue: null, detail: `${sp.supplier.name} price withdrawn`, userId: user.id, userLabel: user.name });
}

/**
 * Bulk entry of a supplier's price list. One line per item:
 *   SKU, unit cost [, min qty, lead time days, valid until YYYY-MM-DD, quote ref]   (comma or tab separated)
 * All lines are checked first; nothing is saved if any line is invalid.
 */
export async function importSupplierPrices(user: PriceUser, supplierId: string, text: string) {
  need(user, "suppliers.manage");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0] && /^sku[\t,]/i.test(lines[0])) lines.shift();
  if (!lines.length) throw new PricingDataError("Paste at least one line.");
  const errors: string[] = [];
  const parsedRows: SupplierPriceInput[] = [];
  const numOrNull = (s: string | undefined) => {
    if (!s || s.trim() === "") return null;
    const cleaned = s.replace(/[^\d.-]/g, "");
    return cleaned === "" ? Number.NaN : Number(cleaned);
  };
  for (const [i, line] of lines.entries()) {
    const cells = (line.includes("\t") ? line.split("\t") : line.split(",")).map((c) => c.trim().replace(/^"|"$/g, ""));
    const [sku, cost, minQty, lead, validUntil, quoteRef] = cells;
    const item = sku ? await db.query.products.findFirst({ where: and(sql`lower(${products.sku}) = ${sku.toLowerCase()}`, isNull(products.deletedAt)) }) : undefined;
    const unitCost = numOrNull(cost);
    if (!item) errors.push(`Line ${i + 1}: unknown SKU “${sku ?? ""}”`);
    else if (unitCost === null || !Number.isFinite(unitCost) || unitCost < 0) errors.push(`Line ${i + 1}: invalid unit cost “${cost ?? ""}”`);
    else if (validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) errors.push(`Line ${i + 1}: valid-until must be YYYY-MM-DD`);
    else if ([numOrNull(minQty), numOrNull(lead)].some((n) => n !== null && !Number.isFinite(n))) errors.push(`Line ${i + 1}: min qty / lead time must be numbers`);
    else parsedRows.push({ productId: item.id, supplierId, unitCost, minQty: numOrNull(minQty), leadTimeDays: numOrNull(lead), validUntil: validUntil ?? "", quoteRef: quoteRef ?? "" });
  }
  if (errors.length) throw new PricingDataError(`Nothing was saved. ${errors.slice(0, 10).join("; ")}${errors.length > 10 ? ` (+${errors.length - 10} more)` : ""}`);
  let changed = 0;
  await db.transaction(async (tx) => {
    for (const r of parsedRows) if ((await upsertSupplierPrice(user, r, tx)).changed) changed++;
  });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "supplier.price_import", entityType: "supplier", entityId: supplierId, detail: { lines: parsedRows.length, changed } });
  return { lines: parsedRows.length, changed };
}

// ───────────────────────── Comparison & history ─────────────────────────

export async function comparison(f: { q?: string; category?: string; filter?: string } = {}) {
  const items = await listItems({ ...f, filter: f.filter === "outdated" || f.filter === "no-price" ? f.filter : undefined });
  const ids = items.map((i) => i.id);
  const prices = ids.length
    ? await db.query.supplierPrices.findMany({ where: and(inArray(supplierPrices.productId, ids), eq(supplierPrices.status, "ACTIVE")), with: { supplier: true }, orderBy: asc(supplierPrices.unitCost) })
    : [];
  const t = await today();
  const rows = items.map((item) => {
    const ps = prices
      .filter((p) => p.productId === item.id && !p.supplier.deletedAt)
      .map((p) => ({ ...p, expired: isExpired(p.validUntil, t), supplierActive: p.supplier.active }));
    const valid = ps.filter((p) => !p.expired && p.supplierActive);
    const lowest = valid[0] ?? null;
    const highest = valid[valid.length - 1] ?? null;
    return { item, prices: ps, lowestId: lowest?.id ?? null, spreadPct: lowest && highest && lowest.unitCost > 0 ? Math.round(((highest.unitCost - lowest.unitCost) / lowest.unitCost) * 1000) / 10 : null };
  });
  const supplierIds = [...new Set(prices.map((p) => p.supplierId))];
  const supplierList = (await db.query.suppliers.findMany({ where: supplierIds.length ? inArray(suppliers.id, supplierIds) : sql`false`, orderBy: asc(suppliers.name) })).filter((s) => !s.deletedAt);
  return { rows: f.filter === "multi" ? rows.filter((r) => r.prices.length > 1) : rows, suppliers: supplierList, today: t };
}

export async function itemDetail(productId: string) {
  const item = await db.query.products.findFirst({ where: eq(products.id, productId) });
  if (!item) return null;
  const [prices, hist] = await Promise.all([
    db.query.supplierPrices.findMany({ where: eq(supplierPrices.productId, productId), with: { supplier: true }, orderBy: desc(supplierPrices.createdAt) }),
    db.query.itemPriceHistory.findMany({ where: eq(itemPriceHistory.productId, productId), orderBy: desc(itemPriceHistory.createdAt), limit: 300 }),
  ]);
  const supplierNames = new Map(prices.map((p) => [p.supplierId, p.supplier.name]));
  return { item, prices, history: hist.map((h) => ({ ...h, supplierName: h.supplierId ? supplierNames.get(h.supplierId) ?? "" : "" })), today: await today() };
}

export async function supplierDetail(id: string) {
  const supplier = await db.query.suppliers.findFirst({ where: eq(suppliers.id, id) });
  if (!supplier) return null;
  const prices = await db.query.supplierPrices.findMany({ where: and(eq(supplierPrices.supplierId, id), eq(supplierPrices.status, "ACTIVE")), with: { product: true }, orderBy: asc(supplierPrices.createdAt) });
  return { supplier, prices: prices.filter((p) => !p.product.deletedAt).sort((a, b) => a.product.sku.localeCompare(b.product.sku)), today: await today() };
}

/** Markup changes are part of the price history too. */
export async function setMarkup(user: PriceUser, category: string, markupPct: number) {
  need(user, "pricing.manage");
  if (!Number.isFinite(markupPct) || markupPct < 0 || markupPct > 500) throw new PricingDataError("Markup must be between 0 and 500%");
  const old = await db.query.pricingRules.findFirst({ where: eq(pricingRules.category, category) });
  await db.insert(pricingRules).values({ category, markupPct }).onConflictDoUpdate({ target: pricingRules.category, set: { markupPct } });
  if (old?.markupPct !== markupPct) await history(db, { category, kind: "MARKUP", oldValue: old?.markupPct ?? null, newValue: markupPct, detail: `Markup % for ${category}`, userId: user.id, userLabel: user.name });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "pricing.markup_update", detail: { category, markupPct } });
}

export async function markupHistory() {
  return db.query.itemPriceHistory.findMany({ where: eq(itemPriceHistory.kind, "MARKUP"), orderBy: desc(itemPriceHistory.createdAt), limit: 100 });
}
