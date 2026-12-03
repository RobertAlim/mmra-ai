import Link from "next/link";
import { notFound } from "next/navigation";
import { archiveItemAction, removeSupplierPriceAction, saveSupplierPriceAction, selectPriceAction } from "@/app/actions/pricing";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { isExpired, itemDetail, listSuppliers } from "@/lib/pricing/service";
import { getSetting } from "@/lib/settings";
import { fmtDate } from "@/lib/util";

const KIND: Record<string, string> = { STANDARD_COST: "Standard cost", SUPPLIER_PRICE: "Supplier price", SELECTION: "Selection", EFFECTIVE_COST: "Price in use", MARKUP: "Markup" };

export default async function ItemPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await itemDetail(id);
  if (!d) notFound();
  const { item, prices, history, today } = d;
  const owner = hasPermission(user, "pricing.manage");
  const canSuppliers = hasPermission(user, "suppliers.manage");
  const [company, supplierList] = await Promise.all([getSetting("company"), canSuppliers ? listSuppliers() : Promise.resolve([])]);
  const m = (v: number | null) => (v === null ? "—" : `${company.currency} ${v.toLocaleString("en-PH", { minimumFractionDigits: 2 })}`);
  const active = prices.filter((p) => p.status === "ACTIVE").sort((a, b) => a.unitCost - b.unitCost);
  const archived = prices.filter((p) => p.status !== "ACTIVE");
  const back = `/pricing/items/${id}`;

  return (
    <>
      <PageHeader title={`${item.sku} – ${item.name}`} sub={`${item.category.toLowerCase()}${item.brand ? ` · ${item.brand}` : ""} · per ${item.unit}${item.deletedAt ? " · archived" : item.active ? "" : " · inactive"}`}>
        <Link className="btn secondary" href="/pricing/items">All items</Link>
      </PageHeader>
      <Flash sp={sp} />

      <div className="grid g3">
        <div className="stat"><div className="label">Price in use</div><div className="value">{item.costApproved ? m(item.supplierCost) : "—"}</div><div className="hint">{item.costApproved ? (item.priceSource === "SUPPLIER" ? "selected supplier price" : "standard cost") : "no price selected – quotations will flag this item"}</div></div>
        <div className="stat"><div className="label">Standard cost</div><div className="value">{m(item.standardCost)}</div><div className="hint">edit in the items grid</div></div>
        <div className="stat"><div className="label">Supplier prices</div><div className="value">{active.length}</div><div className="hint">{active[0] ? `lowest ${m(active[0].unitCost)}` : "none yet"}</div></div>
      </div>
      {item.selectionOutdated && <div className="notice mt-3">The supplier price this item uses was changed, withdrawn or its supplier archived. The old price stays in use until the owner selects again.</div>}
      {item.specs && <div className="card mt-3"><h3>Specifications</h3><p style={{ whiteSpace: "pre-wrap" }}>{item.specs}</p>{item.notes && <p className="small muted">{item.notes}</p>}</div>}

      <div className="card mt-3">
        <h2>Supplier prices</h2>
        {active.length === 0 ? (
          <p className="muted small">No current supplier prices.</p>
        ) : (
          <table>
            <thead><tr><th>Supplier</th><th className="num">Unit cost</th><th className="num">Min qty</th><th className="num">Lead time</th><th>Valid until</th><th>Quote</th><th /></tr></thead>
            <tbody>
              {active.map((p, k) => {
                const expired = isExpired(p.validUntil, today);
                const inUse = item.selectedSupplierPriceId === p.id && item.priceSource === "SUPPLIER";
                return (
                  <tr key={p.id} style={expired ? { opacity: 0.6 } : undefined}>
                    <td><Link href={`/pricing/suppliers/${p.supplierId}`}>{p.supplier.name}</Link>{!p.supplier.active && <span className="badge mute"> archived</span>}</td>
                    <td className="num"><b>{m(p.unitCost)}</b>{k === 0 && !expired && <span className="badge ok" style={{ marginLeft: 6 }}>lowest</span>}</td>
                    <td className="num">{p.minQty ?? "—"}</td>
                    <td className="num">{p.leadTimeDays !== null ? `${p.leadTimeDays} d` : "—"}</td>
                    <td className="small">{p.validUntil || "open"}{expired && <span className="badge bad" style={{ marginLeft: 6 }}>expired</span>}</td>
                    <td className="small">{p.quoteRef || "—"}<div className="muted">{fmtDate(p.createdAt, false)}</div></td>
                    <td className="right">
                      <span className="row" style={{ justifyContent: "flex-end" }}>
                        {inUse ? <span className="badge ok">in use</span> : owner && p.supplier.active && (
                          <form action={selectPriceAction}>
                            <input type="hidden" name="productId" value={item.id} /><input type="hidden" name="source" value="SUPPLIER" /><input type="hidden" name="supplierPriceId" value={p.id} /><input type="hidden" name="back" value={back} />
                            <SubmitButton className="small" confirm={expired ? "This quote has expired. Use it anyway?" : undefined}>Use this price</SubmitButton>
                          </form>
                        )}
                        {canSuppliers && (
                          <form action={removeSupplierPriceAction}>
                            <input type="hidden" name="supplierPriceId" value={p.id} /><input type="hidden" name="back" value={back} />
                            <SubmitButton className="small secondary" confirm="Withdraw this supplier price? It stays in the history.">Withdraw</SubmitButton>
                          </form>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {owner && (
          <div className="row" style={{ marginTop: 10 }}>
            {item.standardCost !== null && item.priceSource !== "STANDARD" && (
              <form action={selectPriceAction}><input type="hidden" name="productId" value={item.id} /><input type="hidden" name="source" value="STANDARD" /><input type="hidden" name="back" value={back} /><SubmitButton className="small secondary">Use standard cost ({m(item.standardCost)})</SubmitButton></form>
            )}
            {item.priceSource && (
              <form action={selectPriceAction}><input type="hidden" name="productId" value={item.id} /><input type="hidden" name="source" value="NONE" /><input type="hidden" name="back" value={back} /><SubmitButton className="small secondary" confirm="Clear the price? New quotations will flag this item as unpriced.">Clear price</SubmitButton></form>
            )}
          </div>
        )}
      </div>

      {canSuppliers && supplierList.length > 0 && !item.deletedAt && (
        <form action={saveSupplierPriceAction} className="card">
          <h2>Add or update a supplier price</h2>
          <input type="hidden" name="productId" value={item.id} /><input type="hidden" name="back" value={back} />
          <div className="grid g4" style={{ gap: 10 }}>
            <Field label="Supplier"><select name="supplierId" required>{supplierList.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
            <Field label={`Unit cost (${company.currency})`}><input name="unitCost" type="number" step="0.01" min={0} required /></Field>
            <Field label="Min qty"><input name="minQty" type="number" step="any" min={0} /></Field>
            <Field label="Lead time (days)"><input name="leadTimeDays" type="number" min={0} /></Field>
            <Field label="Valid until"><input name="validUntil" type="date" /></Field>
            <Field label="Quote reference"><input name="quoteRef" /></Field>
            <Field label="Notes" ><input name="notes" /></Field>
          </div>
          <SubmitButton className="secondary">Save supplier price</SubmitButton>
          <p className="small muted" style={{ marginTop: 6 }}>Saving replaces this supplier&apos;s current price for the item; the previous one is kept in history. {owner ? "" : "The owner decides which price the item uses."}</p>
        </form>
      )}

      <div className="card">
        <h2>Price history</h2>
        {history.length === 0 ? <p className="muted small">No changes recorded.</p> : (
          <table>
            <thead><tr><th>When</th><th>Change</th><th className="num">From</th><th className="num">To</th><th>Detail</th><th>By</th></tr></thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td className="small" style={{ whiteSpace: "nowrap" }}>{fmtDate(h.createdAt)}</td>
                  <td>{KIND[h.kind] ?? h.kind}{h.supplierName ? <div className="small muted">{h.supplierName}</div> : null}</td>
                  <td className="num">{m(h.oldValue)}</td>
                  <td className="num">{m(h.newValue)}</td>
                  <td className="small">{h.detail}</td>
                  <td className="small">{h.userLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {archived.length > 0 && (
          <details style={{ marginTop: 10 }}>
            <summary className="small">{archived.length} earlier supplier price(s)</summary>
            <table className="mt-2">
              <tbody>{archived.map((p) => <tr key={p.id}><td>{p.supplier.name}</td><td className="num">{m(p.unitCost)}</td><td className="small">{p.quoteRef}</td><td className="small muted">{fmtDate(p.createdAt, false)} – {p.archivedAt ? fmtDate(p.archivedAt, false) : ""}</td></tr>)}</tbody>
            </table>
          </details>
        )}
      </div>

      {owner && (
        <form action={archiveItemAction} className="card">
          <input type="hidden" name="productId" value={item.id} />
          {item.deletedAt && <input type="hidden" name="restore" value="1" />}
          <SubmitButton className="secondary" confirm={item.deletedAt ? undefined : "Archive this item? It will no longer be available for new quotations."}>{item.deletedAt ? "Restore item" : "Archive item"}</SubmitButton>
        </form>
      )}
    </>
  );
}
