import Link from "next/link";
import { saveSupplierAction } from "@/app/actions/pricing";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Field, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { listSuppliers } from "@/lib/pricing/service";

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const canManage = hasPermission(user, "suppliers.manage");
  const showArchived = sp.archived === "1";
  const rows = await listSuppliers(showArchived);

  return (
    <>
      <PageHeader title="Suppliers" sub="Supplier records and their price lists">
        <Link className="btn secondary" href="/pricing/compare">Price comparison</Link>
        <Link className="btn secondary" href={showArchived ? "/pricing/suppliers" : "/pricing/suppliers?archived=1"}>{showArchived ? "Hide archived" : "Show archived"}</Link>
      </PageHeader>
      <Flash sp={sp} />
      <div className={canManage ? "grid g2" : ""} style={{ gridTemplateColumns: canManage ? "1.6fr 1fr" : undefined }}>
        <div className="card overflow-x-auto">
          {rows.length === 0 ? (
            <Empty>No suppliers yet.</Empty>
          ) : (
            <table>
              <thead><tr><th>Supplier</th><th>Contact</th><th>Terms</th><th className="num">Lead time</th><th className="num">Prices</th></tr></thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} style={s.deletedAt ? { opacity: 0.55 } : undefined}>
                    <td><Link href={`/pricing/suppliers/${s.id}`}><b>{s.name}</b></Link>{s.deletedAt && <span className="badge mute" style={{ marginLeft: 6 }}>archived</span>}{s.tin && <div className="small muted">TIN {s.tin}</div>}</td>
                    <td className="small">{[s.contactPerson, s.phone, s.email].filter(Boolean).join(" · ") || "—"}</td>
                    <td className="small">{s.paymentTerms || "—"}</td>
                    <td className="num">{s.leadTimeDays !== null ? `${s.leadTimeDays} d` : "—"}</td>
                    <td className="num">{s.prices}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {canManage && (
          <form action={saveSupplierAction} className="card">
            <h2>Add supplier</h2>
            <Field label="Name *"><input name="name" required /></Field>
            <div className="grid g2" style={{ gap: 10 }}>
              <Field label="Contact person"><input name="contactPerson" /></Field>
              <Field label="Phone"><input name="phone" /></Field>
              <Field label="Email"><input name="email" type="email" /></Field>
              <Field label="TIN"><input name="tin" /></Field>
              <Field label="Payment terms"><input name="paymentTerms" placeholder="e.g. 30 days, COD" /></Field>
              <Field label="Typical lead time (days)"><input name="leadTimeDays" type="number" min={0} /></Field>
            </div>
            <Field label="Address"><input name="address" /></Field>
            <SubmitButton>Add supplier</SubmitButton>
          </form>
        )}
      </div>
    </>
  );
}
