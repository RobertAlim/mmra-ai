import { sql } from "drizzle-orm";
import Link from "next/link";
import { ItemsGrid } from "@/components/pricing/ItemsGrid";
import { Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { supplierPrices } from "@/db/schema";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { pricingReadiness } from "@/lib/cctv/pricing";
import { PRODUCT_CATEGORIES } from "@/lib/constants";
import { listItems } from "@/lib/pricing/service";
import { getSetting } from "@/lib/settings";

const FILTERS = [
  { key: "", label: "Active" },
  { key: "no-price", label: "No price" },
  { key: "outdated", label: "Needs re-selection" },
  { key: "inactive", label: "Inactive" },
  { key: "all", label: "All" },
];

export default async function ItemsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const editable = hasPermission(user, "pricing.manage");
  const [items, counts, ready, company] = await Promise.all([
    listItems({ q: sp.q, category: sp.category, filter: sp.filter }),
    db.select({ productId: supplierPrices.productId, n: sql<number>`count(*)`.mapWith(Number) }).from(supplierPrices).where(sql`${supplierPrices.status} = 'ACTIVE'`).groupBy(supplierPrices.productId),
    pricingReadiness(),
    getSetting("company"),
  ]);
  const count = new Map(counts.map((c) => [c.productId, c.n]));
  const gridKey = `${items.length}:${items.reduce((m, i) => Math.max(m, i.updatedAt.getTime()), 0)}:${sp.q ?? ""}:${sp.category ?? ""}:${sp.filter ?? ""}`;
  const qs = (extra: Record<string, string>) => `/pricing/items?${new URLSearchParams(Object.entries({ ...sp, ...extra }).filter(([k, v]) => v && k !== "ok" && k !== "error")).toString()}`;

  return (
    <>
      <PageHeader title="Items & prices" sub="Item master – standard costs, the price each item uses, and supplier coverage">
        <a className="btn secondary" href={`/api/pricing/items/export${sp.category ? `?category=${sp.category}` : ""}`}>Export CSV</a>
        <Link className="btn secondary" href="/pricing/compare">Compare suppliers</Link>
      </PageHeader>
      <Flash sp={sp} />
      {ready.ok ? <div className="flash ok">Pricing is ready for quotations.</div> : <div className="notice">Pricing setup still missing: {ready.missing.join("; ")}</div>}
      {!editable && <div className="notice">Read only – only the owner can change items and prices.</div>}

      <div className="row" style={{ marginBottom: 10 }}>
        {FILTERS.map((f) => (
          <Link key={f.key} href={qs({ filter: f.key })} className={`badge ${(sp.filter ?? "") === f.key ? "" : "mute"}`} style={{ textDecoration: "none" }}>{f.label}</Link>
        ))}
      </div>
      <form className="card row">
        <input name="q" placeholder="Search SKU, name or brand" defaultValue={sp.q} style={{ maxWidth: 280 }} />
        <select name="category" defaultValue={sp.category ?? ""} style={{ maxWidth: 200 }}>
          <option value="">All categories</option>
          {PRODUCT_CATEGORIES.map((c) => <option key={c} value={c}>{c.toLowerCase()}</option>)}
        </select>
        {sp.filter && <input type="hidden" name="filter" value={sp.filter} />}
        <button type="submit">Filter</button>
        <span className="small muted">{items.length} item(s)</span>
      </form>

      <div className="card">
        <ItemsGrid
          key={gridKey}
          editable={editable}
          currency={company.currency}
          categories={PRODUCT_CATEGORIES}
          initial={items.map((i) => ({
            id: i.id,
            sku: i.sku,
            name: i.name,
            category: i.category,
            brand: i.brand,
            unit: i.unit,
            pack: i.packQty ? `${i.packQty} ${i.packUnit}` : "",
            standardCost: i.standardCost,
            notes: i.notes,
            specs: i.specs,
            active: i.active,
            priceInUse: i.costApproved ? i.supplierCost : null,
            priceSource: i.costApproved ? i.priceSource : "",
            outdated: i.selectionOutdated,
            supplierCount: count.get(i.id) ?? 0,
          }))}
        />
      </div>
    </>
  );
}
