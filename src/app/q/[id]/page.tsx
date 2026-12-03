import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { db } from "@/db";
import { proposals } from "@/db/schema";
import { getSetting } from "@/lib/settings";
import { proposalLists } from "@/lib/sales/proposals";
import { fmtDate, money, verifySignature } from "@/lib/util";

export const dynamic = "force-dynamic";

/** Customer-facing quotation (signed link). Shows selling prices only – never costs or margins. */
export default async function QuotationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!sp.s || !verifySignature(`quote:${id}`, sp.s)) notFound();
  const p = await db.query.proposals.findFirst({ where: eq(proposals.id, id), with: { items: true, lead: { with: { company: true, contact: true } } } });
  if (!p || !["SENT", "CUSTOMER_ACCEPTED", "CUSTOMER_DECLINED", "PENDING_SEND_APPROVAL", "DRAFT"].includes(p.status)) notFound();
  const company = await getSetting("company");
  const { specs } = proposalLists(p);
  const cur = company.currency;

  return (
    <div style={{ maxWidth: 860, margin: "30px auto", padding: "0 16px" }}>
      <div className="card">
        <div className="row between">
          <div>
            <h1>{company.name}</h1>
            <div className="small muted">{company.address}{company.phone ? ` · ${company.phone}` : ""}{company.email ? ` · ${company.email}` : ""}{company.tin ? ` · TIN ${company.tin}` : ""}</div>
          </div>
          <div className="right">
            <h2>QUOTATION</h2>
            <div>{p.number} (v{p.version})</div>
            <div className="small muted">Date {fmtDate(p.createdAt, false)} · Valid until {fmtDate(p.validUntil, false)}</div>
          </div>
        </div>
        <hr />
        <p><b>Prepared for:</b> {p.lead.contact?.fullName}{p.lead.contact?.position ? `, ${p.lead.contact.position}` : ""}{p.lead.company ? ` – ${p.lead.company.name}` : ""}</p>
        <h3>Proposed system</h3>
        <p>{p.designSummary}</p>
        <ul>{specs.map((s, i) => <li key={i}>{s}</li>)}</ul>
        <table>
          <thead><tr><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {p.items.map((i) => (
              <tr key={i.id}><td>{i.description}</td><td className="num">{i.quantity} {i.unit}</td><td className="num">{money(i.unitPrice, cur)}</td><td className="num">{money(i.linePrice, cur)}</td></tr>
            ))}
            {p.discount > 0 && <tr><td colSpan={3} className="right">Discount</td><td className="num">−{money(p.discount, cur)}</td></tr>}
            <tr><td colSpan={3} className="right">Subtotal</td><td className="num">{money(p.subtotal, cur)}</td></tr>
            <tr><td colSpan={3} className="right">VAT ({p.vatRate}%)</td><td className="num">{money(p.vatAmount, cur)}</td></tr>
            <tr><td colSpan={3} className="right"><b>Total</b></td><td className="num"><b>{money(p.total, cur)}</b></td></tr>
          </tbody>
        </table>
        {p.paymentTerms && <p style={{ marginTop: 12 }}><b>Payment terms:</b> {p.paymentTerms}</p>}
        {p.warrantyTerms && <p><b>Warranty:</b> {p.warrantyTerms}</p>}
        <p className="small muted" style={{ marginTop: 12 }}>This quotation is subject to site verification and is not a binding contract until confirmed in writing by {company.name}.</p>
      </div>
    </div>
  );
}
