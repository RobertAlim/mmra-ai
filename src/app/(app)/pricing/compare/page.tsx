import Link from "next/link";
import { selectLowestAction, selectPriceAction } from "@/app/actions/pricing";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { PRODUCT_CATEGORIES } from "@/lib/constants";
import { comparison } from "@/lib/pricing/service";
import { getSetting } from "@/lib/settings";

const FILTERS = [
  { key: "", label: "All active items" },
  { key: "multi", label: "2+ suppliers" },
  { key: "no-price", label: "No price selected" },
  { key: "outdated", label: "Needs re-selection" },
];

export default async function ComparePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const owner = hasPermission(user, "pricing.manage");
  const [{ rows, suppliers }, company] = await Promise.all([comparison({ q: sp.q, category: sp.category, filter: sp.filter }), getSetting("company")]);
  const fmt = (v: number) => v.toLocaleString("en-PH", { minimumFractionDigits: 2 });
  const qs = (extra: Record<string, string>) => `/pricing/compare?${new URLSearchParams(Object.entries({ ...sp, ...extra }).filter(([k, v]) => v && k !== "ok" && k !== "error")).toString()}`;
  const back = qs({});

  return (
    <>
      <PageHeader title="Supplier price comparison" sub={`All current supplier prices side by side (${company.currency}). Green = lowest valid price; outlined = price in use.`}>
        <Link className="btn secondary" href="/pricing/suppliers">Suppliers</Link>
      </PageHeader>
      <Flash sp={sp} />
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
      </form>

      {rows.length === 0 ? (
        <div className="card"><Empty>No items match.</Empty></div>
      ) : (
        <div className="card">
          {owner && (
            <form id="lowest" action={selectLowestAction} className="row" style={{ marginBottom: 10 }}>
              <input type="hidden" name="back" value={back} />
              <SubmitButton className="small" confirm="Use the lowest valid supplier price for every ticked item? This changes the prices used in new quotations.">Use lowest valid price for ticked items</SubmitButton>
              <span className="small muted">Nothing is selected automatically – this only runs when you click it. Items not already on their lowest valid price are pre-ticked.</span>
            </form>
          )}
          <div className="overflow-auto" style={{ maxHeight: "70vh" }}>
            <table style={{ minWidth: 300 + suppliers.length * 140 }}>
              <thead className="sticky top-0">
                <tr>
                  {owner && <th style={{ width: 30 }} />}
                  <th>Item</th>
                  <th className="num">In use</th>
                  {suppliers.map((s) => <th key={s.id} className="num"><Link href={`/pricing/suppliers/${s.id}`}>{s.name}</Link></th>)}
                  <th className="num">Spread</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ item, prices, lowestId, spreadPct }) => (
                  <tr key={item.id}>
                    {owner && <td><input type="checkbox" name="productIds" value={item.id} form="lowest" defaultChecked={!!lowestId && item.selectedSupplierPriceId !== lowestId} /></td>}
                    <td><Link href={`/pricing/items/${item.id}`}><b>{item.sku}</b></Link><div className="small">{item.name}</div></td>
                    <td className="num small">
                      {item.costApproved && item.priceSource ? <><b>{fmt(item.supplierCost!)}</b><div className="muted">{item.priceSource.toLowerCase()}{item.selectionOutdated ? <span className="text-amber-700"> · re-select</span> : ""}</div></> : <span className="badge warn">none</span>}
                    </td>
                    {suppliers.map((s) => {
                      const p = prices.find((x) => x.supplierId === s.id);
                      if (!p) return <td key={s.id} className="num muted">—</td>;
                      const inUse = item.selectedSupplierPriceId === p.id && item.priceSource === "SUPPLIER";
                      const lowest = p.id === lowestId;
                      return (
                        <td key={s.id} className="num" style={{ background: lowest ? "#ecfccb" : undefined, outline: inUse ? "2px solid #65a30d" : undefined, outlineOffset: -2 }}>
                          <span style={{ textDecoration: p.expired ? "line-through" : undefined }}>{fmt(p.unitCost)}</span>
                          <div className="small muted">{p.expired ? "expired" : p.validUntil ? `to ${p.validUntil}` : ""}{p.leadTimeDays !== null ? ` · ${p.leadTimeDays}d` : ""}</div>
                          {owner && !inUse && p.supplierActive && !p.expired && (
                            <form action={selectPriceAction}>
                              <input type="hidden" name="productId" value={item.id} /><input type="hidden" name="source" value="SUPPLIER" /><input type="hidden" name="supplierPriceId" value={p.id} /><input type="hidden" name="back" value={back} />
                              <button type="submit" className="small secondary" style={{ padding: "1px 8px", marginTop: 2 }}>use</button>
                            </form>
                          )}
                        </td>
                      );
                    })}
                    <td className="num small">{spreadPct !== null && prices.length > 1 ? `${spreadPct}%` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
