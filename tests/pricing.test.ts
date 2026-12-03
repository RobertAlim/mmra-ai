/** Phase 5 – item master, suppliers, versioned supplier prices, owner selection, history and quotation snapshots. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { makeUser, setupDb } from "./helpers";

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, sup: U;

before(async () => {
  await setupDb();
  owner = await makeUser("owner@mmra.ph", ["OWNER"]);
  admin = await makeUser("admin@mmra.ph", ["ADMIN"]);
  sup = await makeUser("sup@mmra.ph", ["TECHNICAL_SUPERVISOR"]);
});
after(async () => {
  const { closeDb } = await import("../src/db");
  await closeDb();
});

const row = (sku: string, extra: Record<string, unknown> = {}) => ({ sku, name: `${sku} item`, category: "CAMERA", brand: "", specs: "", unit: "pc", standardCost: null, notes: "", active: true, ...extra });

test("items grid: owner only, validation, SKU uniqueness, standard cost becomes the price", async () => {
  const p = await import("../src/lib/pricing/service");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  await assert.rejects(p.saveItems(admin, [row("CAM-4MP")]), /Only the owner/);
  await assert.rejects(p.saveItems(owner, [row("A"), row("a")]), /more than once/);
  await assert.rejects(p.saveItems(owner, [row("X", { category: "SPACESHIP" })]), /Row 1 \(category\)/);
  const r = await p.saveItems(owner, [row("CAM-4MP", { standardCost: 2500 }), row("NVR-16", { category: "RECORDER" })]);
  assert.deepEqual(r, { created: 2, updated: 0, priceChanges: 1 });
  const cam = (await db.query.products.findFirst({ where: eq(S.products.sku, "CAM-4MP") }))!;
  assert.equal(cam.supplierCost, 2500);
  assert.equal(cam.priceSource, "STANDARD");
  assert.equal(cam.costApproved, true);
  const nvr = (await db.query.products.findFirst({ where: eq(S.products.sku, "NVR-16") }))!;
  assert.equal(nvr.supplierCost, null);
  // Unchanged rows are not rewritten; a changed standard cost updates the price and history
  const r2 = await p.saveItems(owner, [{ ...row("CAM-4MP", { standardCost: 2600 }), id: cam.id }, { ...row("NVR-16", { category: "RECORDER" }), id: nvr.id }]);
  assert.deepEqual(r2, { created: 0, updated: 1, priceChanges: 1 });
  assert.equal((await db.query.products.findFirst({ where: eq(S.products.id, cam.id) }))!.supplierCost, 2600);
  await assert.rejects(p.saveItems(owner, [row("cam-4mp")]), /already used/);
});

test("suppliers & prices: versioned prices, explicit owner selection, outdated flag, lowest valid", async () => {
  const p = await import("../src/lib/pricing/service");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq, and } = await import("drizzle-orm");
  await assert.rejects(p.saveSupplier(sup, null, { name: "Nope" }), /cannot manage/);
  const a = await p.saveSupplier(owner, null, { name: "Alpha Trading", email: "sales@alpha.ph", leadTimeDays: 3 });
  const b = await p.saveSupplier(owner, null, { name: "Beta Supply" });
  await assert.rejects(p.saveSupplier(owner, null, { name: "alpha trading" }), /already exists/);
  await assert.rejects(p.saveSupplier(owner, null, { name: "Bad", email: "x" }), /Email/);

  const cam = (await db.query.products.findFirst({ where: eq(S.products.sku, "CAM-4MP") }))!;
  await p.upsertSupplierPrice(owner, { productId: cam.id, supplierId: a, unitCost: 2400, quoteRef: "Q-1", validUntil: "2099-01-31" });
  await p.upsertSupplierPrice(owner, { productId: cam.id, supplierId: b, unitCost: 2300, validUntil: "2000-01-01" }); // expired
  // Entering prices never changes the item price by itself
  assert.equal((await db.query.products.findFirst({ where: eq(S.products.id, cam.id) }))!.supplierCost, 2600);

  // Lowest *valid* price is Alpha (Beta's quote has expired)
  const sel = await p.selectLowest(owner, [cam.id]);
  assert.equal(sel.selected, 1);
  let item = (await db.query.products.findFirst({ where: eq(S.products.id, cam.id) }))!;
  assert.equal(item.supplierCost, 2400);
  assert.equal(item.priceSource, "SUPPLIER");
  await assert.rejects(p.selectLowest(admin, [cam.id]), /Only the owner/);

  // Owner updates Alpha's price → archived + new row, applied immediately because the owner did it
  await p.upsertSupplierPrice(owner, { productId: cam.id, supplierId: a, unitCost: 2450, quoteRef: "Q-2", validUntil: "2099-01-31" });
  item = (await db.query.products.findFirst({ where: eq(S.products.id, cam.id) }))!;
  assert.equal(item.supplierCost, 2450);
  const rows = await db.select().from(S.supplierPrices).where(and(eq(S.supplierPrices.productId, cam.id), eq(S.supplierPrices.supplierId, a)));
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((r) => r.status === "ACTIVE").length, 1);

  // Withdrawn price → item flagged for re-selection, price kept until the owner decides
  await p.removeSupplierPrice(owner, item.selectedSupplierPriceId!);
  item = (await db.query.products.findFirst({ where: eq(S.products.id, cam.id) }))!;
  assert.equal(item.selectionOutdated, true);
  assert.equal(item.supplierCost, 2450);
  await p.selectPrice(owner, cam.id, { source: "STANDARD" });
  item = (await db.query.products.findFirst({ where: eq(S.products.id, cam.id) }))!;
  assert.equal(item.supplierCost, 2600);
  assert.equal(item.selectionOutdated, false);

  const hist = await db.select().from(S.itemPriceHistory).where(eq(S.itemPriceHistory.productId, cam.id));
  const kinds = hist.map((h) => h.kind);
  for (const k of ["STANDARD_COST", "SUPPLIER_PRICE", "SELECTION", "EFFECTIVE_COST"]) assert.ok(kinds.includes(k), k);
  assert.ok(hist.every((h) => h.userLabel));

  // Archiving a supplier flags items using its prices
  const nvr = (await db.query.products.findFirst({ where: eq(S.products.sku, "NVR-16") }))!;
  await p.upsertSupplierPrice(owner, { productId: nvr.id, supplierId: b, unitCost: 9000 });
  await p.selectLowest(owner, [nvr.id]);
  await p.setSupplierArchived(owner, b, true);
  assert.equal((await db.query.products.findFirst({ where: eq(S.products.id, nvr.id) }))!.selectionOutdated, true);
  await assert.rejects(p.selectLowest(owner, [nvr.id]).then((r) => { if (r.skipped.length) throw new Error(r.skipped[0]); }), /no valid supplier price/);
});

test("bulk supplier price list is all-or-nothing; comparison marks lowest and expired", async () => {
  const p = await import("../src/lib/pricing/service");
  await p.saveItems(owner, [row("SW-8", { category: "NETWORK" }), row("HDD-4", { category: "STORAGE" })]);
  const c = await p.saveSupplier(owner, null, { name: "Gamma Electronics" });
  const d = await p.saveSupplier(owner, null, { name: "Delta Tech" });
  await assert.rejects(p.importSupplierPrices(owner, c, "SW-8, 3500\nNOPE, 10\nHDD-4, abc"), /Nothing was saved.*unknown SKU.*invalid unit cost/);
  const r = await p.importSupplierPrices(owner, c, "SKU,cost\nSW-8\t3500\t1\t2\t2099-12-31\tGQ-7\nHDD-4, 4100");
  assert.deepEqual(r, { lines: 2, changed: 2 });
  assert.deepEqual(await p.importSupplierPrices(owner, c, "SW-8\t3500\t1\t2\t2099-12-31\tGQ-7"), { lines: 1, changed: 0 });
  await p.importSupplierPrices(owner, d, "SW-8, 3300, , , 2001-01-01\nHDD-4, 3900");
  const cmp = await p.comparison({ filter: "multi" });
  const sw = cmp.rows.find((x) => x.item.sku === "SW-8")!;
  assert.equal(sw.prices.length, 2);
  assert.equal(sw.prices.find((x) => x.unitCost === 3300)!.expired, true);
  assert.equal(sw.prices.find((x) => x.id === sw.lowestId)!.unitCost, 3500);
  const hdd = cmp.rows.find((x) => x.item.sku === "HDD-4")!;
  assert.equal(hdd.prices.find((x) => x.id === hdd.lowestId)!.unitCost, 3900);
  assert.equal(hdd.spreadPct, 5.1);
});

test("issued quotations keep their prices after an owner price change", async () => {
  const p = await import("../src/lib/pricing/service");
  const { priceDesign } = await import("../src/lib/cctv/pricing");
  const { setSetting, getSetting } = await import("../src/lib/settings");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  await setSetting("pricing", { ...(await getSetting("pricing")), vatRatePct: 12, installCostPerCamera: 1000, cableCostPerMeter: 20, mobilizationCost: 2000, minMarginPct: 15 });
  await p.setMarkup(owner, "CAMERA", 30);
  await p.setMarkup(owner, "INSTALLATION", 25);
  await assert.rejects(p.setMarkup(admin, "CAMERA", 10), /Only the owner/);
  const cam = (await db.query.products.findFirst({ where: eq(S.products.sku, "CAM-4MP") }))!;
  const before = await priceDesign({ lines: [{ productId: cam.id, quantity: 2 }], cableMeters: 50 });
  assert.equal(before.lines[0].unitCost, 2600);
  await p.saveItems(owner, [{ ...row("CAM-4MP", { standardCost: 2800 }), id: cam.id }]);
  const after = await priceDesign({ lines: [{ productId: cam.id, quantity: 2 }], cableMeters: 50 });
  assert.equal(after.lines[0].unitCost, 2800);
  assert.equal(before.lines[0].unitCost, 2600); // the earlier priced document is a value snapshot
  assert.equal((await p.markupHistory()).length, 2);
});
