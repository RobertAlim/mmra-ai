import { asc } from "drizzle-orm";
import { approvePriceAction, importProductsAction, saveProductAction, saveRuleAction } from "@/app/actions/cctv";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Field, Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { products } from "@/db/schema";
import { enforceRoute } from "@/lib/auth";
import { pricingReadiness } from "@/lib/cctv/pricing";
import { PRODUCT_CATEGORIES } from "@/lib/constants";
import { fmtDate, money } from "@/lib/util";

export default async function CatalogPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const user = await enforceRoute();
  const [rows, rules, ready] = await Promise.all([
    db.query.products.findMany({ orderBy: [asc(products.category), asc(products.name)] }),
    db.query.pricingRules.findMany(),
    pricingReadiness(),
  ]);
  const editing = sp.edit ? rows.find((r) => r.id === sp.edit) : undefined;
  const isOwner = user.permissions.includes("pricing.manage");

  return (
    <>
      <PageHeader title="Products & Pricing" sub="Approved supplier prices and company pricing rules – the only source of proposal prices" />
      <Flash sp={sp} />
      {ready.ok ? <div className="flash ok">Pricing is ready for proposal generation.</div> : <div className="notice">Missing: {ready.missing.join("; ")}</div>}

      <div className="grid g2">
        <div className="card">
          <h2>Markup rules {!isOwner && <span className="badge mute">owner only</span>}</h2>
          <table>
            <tbody>
              {[...PRODUCT_CATEGORIES, "INSTALLATION"].map((cat) => {
                const r = rules.find((x) => x.category === cat);
                return (
                  <tr key={cat}>
                    <td colSpan={3}>
                      <form action={saveRuleAction} className="row">
                        <input type="hidden" name="category" value={cat} />
                        <span style={{ width: 130 }}>{cat}</span>
                        <input name="markupPct" type="number" step="0.01" defaultValue={r?.markupPct} placeholder="markup %" style={{ width: 120 }} disabled={!isOwner} />
                        {isOwner && <SubmitButton className="secondary small">Save</SubmitButton>}
                        {!r && <span className="badge warn">not set</span>}
                      </form>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="small muted">Selling price = approved supplier cost × (1 + markup). Installation price = (cameras × per-camera cost + cable meters × per-meter cost + mobilization) × (1 + INSTALLATION markup). Set installation costs & VAT in Settings → Pricing.</p>
        </div>
        <div className="card">
          <h2>{editing ? `Edit ${editing.sku}` : "Add product"}</h2>
          <form action={saveProductAction}>
            <input type="hidden" name="productId" value={editing?.id ?? ""} />
            <div className="grid g2">
              <Field label="SKU"><input name="sku" defaultValue={editing?.sku} required /></Field>
              <Field label="Category"><select name="category" defaultValue={editing?.category ?? "CAMERA"}>{PRODUCT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
              <Field label="Name"><input name="name" defaultValue={editing?.name} required /></Field>
              <Field label="Brand"><input name="brand" defaultValue={editing?.brand} /></Field>
              <Field label="Supplier"><input name="supplierName" defaultValue={editing?.supplierName} /></Field>
              <Field label="Supplier cost (from supplier quote)"><input name="supplierCost" type="number" step="0.01" defaultValue={editing?.supplierCost ?? ""} /></Field>
              <Field label="Unit"><input name="unit" defaultValue={editing?.unit ?? "pc"} /></Field>
              <Field label=" "><label className="check"><input type="checkbox" name="active" defaultChecked={editing?.active ?? true} /> Active</label></Field>
            </div>
            <Field label="Specifications" hint="Used by the Technical Agent to select products (resolution, channels, PoE, storage size…)"><textarea name="specs" rows={3} defaultValue={editing?.specs} /></Field>
            <SubmitButton>{editing ? "Save product" : "Add product"}</SubmitButton>
          </form>
        </div>
      </div>

      <div className="card">
        <h2>Catalog ({rows.length})</h2>
        {rows.length === 0 ? <Empty>No products yet. Add products with real supplier prices, or import a CSV below.</Empty> : (
          <table>
            <thead><tr><th>SKU</th><th>Product</th><th>Category</th><th>Supplier</th><th className="num">Supplier cost</th><th>Price status</th><th></th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} style={{ opacity: p.active ? 1 : 0.5 }}>
                  <td>{p.sku}</td>
                  <td><b>{p.brand} {p.name}</b><div className="small muted">{p.specs.slice(0, 120)}</div></td>
                  <td>{p.category}</td>
                  <td className="small">{p.supplierName}</td>
                  <td className="num">{money(p.supplierCost)}</td>
                  <td className="small">
                    {p.supplierCost === null ? <span className="badge mute">no price</span> : p.costApproved ? <span className="badge ok" title={`${p.costApprovedBy} ${fmtDate(p.costApprovedAt)}`}>approved</span> : <span className="badge warn">needs approval</span>}
                  </td>
                  <td className="row">
                    <a className="btn secondary small" href={`/cctv/catalog?edit=${p.id}`}>Edit</a>
                    {isOwner && !p.costApproved && p.supplierCost !== null && (
                      <form action={approvePriceAction}><input type="hidden" name="productId" value={p.id} /><SubmitButton className="ok small">Approve price</SubmitButton></form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <details className="card">
        <summary>Import products (CSV)</summary>
        <form action={importProductsAction} style={{ marginTop: 10 }}>
          <Field label="Rows" hint="sku,name,category,brand,specs,unit,supplier,supplierCost – new or changed prices require owner approval">
            <textarea name="csv" rows={8} />
          </Field>
          <SubmitButton className="secondary">Import</SubmitButton>
        </form>
      </details>
    </>
  );
}
