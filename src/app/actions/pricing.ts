"use server";
import { requirePermission } from "@/lib/auth";
import {
  archiveItem,
  importSupplierPrices,
  removeSupplierPrice,
  saveItems,
  saveSupplier,
  selectLowest,
  selectPrice,
  setMarkup,
  setSupplierArchived,
  upsertSupplierPrice,
} from "@/lib/pricing/service";
import { backTo, num, run, str } from "./helpers";

export async function saveItemsAction(fd: FormData) {
  const user = await requirePermission("pricing.manage");
  await run(backTo(fd, "/pricing/items"), async () => {
    let rows: unknown;
    try {
      rows = JSON.parse(str(fd, "rows"));
    } catch {
      throw new Error("Invalid grid data");
    }
    const r = await saveItems(user, rows);
    return `${r.created} added, ${r.updated} updated${r.priceChanges ? `, ${r.priceChanges} price change(s) – apply to new quotations` : ""}`;
  });
}

export async function archiveItemAction(fd: FormData) {
  const user = await requirePermission("pricing.manage");
  const id = str(fd, "productId");
  const restore = str(fd, "restore") === "1";
  await run(`/pricing/items/${id}`, async () => {
    await archiveItem(user, id, restore);
    return restore ? "Item restored" : "Item archived";
  });
}

export async function selectPriceAction(fd: FormData) {
  const user = await requirePermission("pricing.manage");
  const id = str(fd, "productId");
  await run(backTo(fd, `/pricing/items/${id}`), async () => {
    const source = str(fd, "source");
    await selectPrice(user, id, source === "STANDARD" ? { source: "STANDARD" } : source === "NONE" ? { source: "NONE" } : { source: "SUPPLIER", supplierPriceId: str(fd, "supplierPriceId") });
    return "Price selected – applies to new quotations";
  });
}

export async function selectLowestAction(fd: FormData) {
  const user = await requirePermission("pricing.manage");
  await run(backTo(fd, "/pricing/compare"), async () => {
    const ids = fd.getAll("productIds").map(String).filter(Boolean);
    if (!ids.length) throw new Error("Tick the items first");
    const r = await selectLowest(user, ids);
    return `${r.selected} item(s) now use their lowest valid supplier price${r.skipped.length ? `; skipped: ${r.skipped.join(", ")}` : ""}`;
  });
}

const supplierFields = (fd: FormData) => ({
  name: str(fd, "name"),
  contactPerson: str(fd, "contactPerson"),
  phone: str(fd, "phone"),
  email: str(fd, "email"),
  address: str(fd, "address"),
  tin: str(fd, "tin"),
  paymentTerms: str(fd, "paymentTerms"),
  leadTimeDays: num(fd, "leadTimeDays"),
  notes: str(fd, "notes"),
});

export async function saveSupplierAction(fd: FormData) {
  const user = await requirePermission("suppliers.manage");
  const id = str(fd, "supplierId") || null;
  let saved = "";
  await run(
    id ? `/pricing/suppliers/${id}` : "/pricing/suppliers",
    async () => {
      saved = await saveSupplier(user, id, supplierFields(fd));
      return "Supplier saved";
    },
    id ? undefined : () => `/pricing/suppliers/${saved}?ok=${encodeURIComponent("Supplier added – now add their prices")}`,
  );
}

export async function archiveSupplierAction(fd: FormData) {
  const user = await requirePermission("suppliers.manage");
  const id = str(fd, "supplierId");
  const restore = str(fd, "restore") === "1";
  await run(`/pricing/suppliers/${id}`, async () => {
    await setSupplierArchived(user, id, !restore);
    return restore ? "Supplier restored" : "Supplier archived – items using its prices are flagged for re-selection";
  });
}

export async function saveSupplierPriceAction(fd: FormData) {
  const user = await requirePermission("suppliers.manage");
  await run(backTo(fd, "/pricing/compare"), async () => {
    const unitCost = num(fd, "unitCost");
    if (unitCost === null) throw new Error("Enter the unit cost");
    const r = await upsertSupplierPrice(user, {
      productId: str(fd, "productId"),
      supplierId: str(fd, "supplierId"),
      unitCost,
      minQty: num(fd, "minQty"),
      leadTimeDays: num(fd, "leadTimeDays"),
      validUntil: str(fd, "validUntil"),
      quoteRef: str(fd, "quoteRef"),
      notes: str(fd, "notes"),
    });
    return r.changed ? "Supplier price saved" : "No change";
  });
}

export async function removeSupplierPriceAction(fd: FormData) {
  const user = await requirePermission("suppliers.manage");
  await run(backTo(fd, "/pricing/compare"), async () => {
    await removeSupplierPrice(user, str(fd, "supplierPriceId"));
    return "Supplier price withdrawn";
  });
}

export async function importSupplierPricesAction(fd: FormData) {
  const user = await requirePermission("suppliers.manage");
  const id = str(fd, "supplierId");
  await run(`/pricing/suppliers/${id}`, async () => {
    const r = await importSupplierPrices(user, id, str(fd, "lines"));
    return `${r.lines} line(s) read, ${r.changed} price(s) changed`;
  });
}

export async function setMarkupAction(fd: FormData) {
  const user = await requirePermission("pricing.manage");
  await run("/pricing/markups", async () => {
    const m = num(fd, "markupPct");
    if (m === null) throw new Error("Enter a markup %");
    await setMarkup(user, str(fd, "category"), m);
    return `Markup for ${str(fd, "category")} set to ${m}%`;
  });
}
