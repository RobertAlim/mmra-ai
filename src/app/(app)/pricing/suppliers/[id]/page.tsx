import Link from "next/link";
import { notFound } from "next/navigation";
import { archiveSupplierAction, importSupplierPricesAction, removeSupplierPriceAction, saveSupplierAction } from "@/app/actions/pricing";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { isExpired, supplierDetail } from "@/lib/pricing/service";
import { getSetting } from "@/lib/settings";
import { fmtDate } from "@/lib/util";

export default async function SupplierPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await supplierDetail(id);
  if (!d) notFound();
  const { supplier: s, prices, today } = d;
  const canManage = hasPermission(user, "suppliers.manage") && !s.deletedAt;
  const company = await getSetting("company");
  const m = (v: number) => `${company.currency} ${v.toLocaleString("en-PH", { minimumFractionDigits: 2 })}`;
  const back = `/pricing/suppliers/${id}`;
  const tsv = prices.map((p) => [p.product.sku, p.unitCost, p.minQty ?? "", p.leadTimeDays ?? "", p.validUntil, p.quoteRef].join("\t")).join("\n");

  return (
    <>
      <PageHeader title={s.name} sub={[s.contactPerson, s.phone, s.email, s.paymentTerms && `terms: ${s.paymentTerms}`].filter(Boolean).join(" · ") || "Supplier"}>
        {s.deletedAt && <span className="badge mute">Archived</span>}
        <Link className="btn secondary" href="/pricing/suppliers">All suppliers</Link>
      </PageHeader>
      <Flash sp={sp} />

      <div className="card">
        <h2>Price list ({prices.length})</h2>
        {prices.length === 0 ? <p className="muted small">No prices yet.</p> : (
          <div className="overflow-x-auto">
            <table>
              <thead><tr><th>SKU</th><th>Item</th><th className="num">Unit cost</th><th className="num">Min qty</th><th className="num">Lead time</th><th>Valid until</th><th>Quote</th><th>Used?</th><th /></tr></thead>
              <tbody>
                {prices.map((p) => {
                  const expired = isExpired(p.validUntil, today);
                  return (
                    <tr key={p.id}>
                      <td><Link href={`/pricing/items/${p.productId}`}>{p.product.sku}</Link></td>
                      <td>{p.product.name}</td>
                      <td className="num"><b>{m(p.unitCost)}</b></td>
                      <td className="num">{p.minQty ?? "—"}</td>
                      <td className="num">{p.leadTimeDays !== null ? `${p.leadTimeDays} d` : "—"}</td>
                      <td className="small">{p.validUntil || "open"}{expired && <span className="badge bad" style={{ marginLeft: 6 }}>expired</span>}</td>
                      <td className="small">{p.quoteRef || "—"}<div className="muted">{fmtDate(p.createdAt, false)}</div></td>
                      <td>{p.product.selectedSupplierPriceId === p.id ? <span className="badge ok">in use</span> : ""}</td>
                      <td>
                        {canManage && (
                          <form action={removeSupplierPriceAction}>
                            <input type="hidden" name="supplierPriceId" value={p.id} /><input type="hidden" name="back" value={back} />
                            <SubmitButton className="small secondary" confirm="Withdraw this price? It stays in the history.">Withdraw</SubmitButton>
                          </form>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {canManage && (
        <div className="grid g2">
          <form action={importSupplierPricesAction} className="card">
            <h2>Paste price list</h2>
            <input type="hidden" name="supplierId" value={id} />
            <Field label="One item per line" hint="SKU, unit cost [, min qty, lead time days, valid until YYYY-MM-DD, quote ref] – comma or tab separated (paste straight from Excel). Nothing is saved if any line is invalid. Lines you remove here are not deleted – use Withdraw.">
              <textarea name="lines" rows={10} defaultValue={tsv} style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }} />
            </Field>
            <SubmitButton>Save price list</SubmitButton>
          </form>
          <form action={saveSupplierAction} className="card">
            <h2>Supplier details</h2>
            <input type="hidden" name="supplierId" value={id} />
            <Field label="Name"><input name="name" defaultValue={s.name} required /></Field>
            <div className="grid g2" style={{ gap: 10 }}>
              <Field label="Contact person"><input name="contactPerson" defaultValue={s.contactPerson} /></Field>
              <Field label="Phone"><input name="phone" defaultValue={s.phone} /></Field>
              <Field label="Email"><input name="email" type="email" defaultValue={s.email} /></Field>
              <Field label="TIN"><input name="tin" defaultValue={s.tin} /></Field>
              <Field label="Payment terms"><input name="paymentTerms" defaultValue={s.paymentTerms} /></Field>
              <Field label="Typical lead time (days)"><input name="leadTimeDays" type="number" min={0} defaultValue={s.leadTimeDays ?? ""} /></Field>
            </div>
            <Field label="Address"><input name="address" defaultValue={s.address} /></Field>
            <Field label="Notes"><textarea name="notes" rows={2} defaultValue={s.notes} /></Field>
            <SubmitButton className="secondary">Save details</SubmitButton>
          </form>
        </div>
      )}
      {hasPermission(user, "suppliers.manage") && (
        <form action={archiveSupplierAction} className="card">
          <input type="hidden" name="supplierId" value={id} />
          {s.deletedAt && <input type="hidden" name="restore" value="1" />}
          <SubmitButton className="secondary" confirm={s.deletedAt ? undefined : "Archive this supplier? Items using its prices will be flagged for re-selection."}>{s.deletedAt ? "Restore supplier" : "Archive supplier"}</SubmitButton>
        </form>
      )}
    </>
  );
}
