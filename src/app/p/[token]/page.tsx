import { notFound } from "next/navigation";
import { proposalByToken } from "@/lib/proposals/service";
import { money, type ProposalSnapshot } from "@/lib/proposals/template";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

/** Client-facing view of a sent proposal (private link). Shows the frozen, owner-approved version only. */
export default async function ClientProposalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const p = await proposalByToken(token);
  if (!p) notFound();
  const s = JSON.parse(p.archiveSnapshot) as ProposalSnapshot;
  const q = s.quotation;
  return (
    <div style={{ maxWidth: 860, margin: "30px auto", padding: "0 16px" }}>
      <div className="card">
        <div className="row between">
          <div>
            <h1 style={{ margin: 0 }}>{s.company.name}</h1>
            <div className="small muted">{[s.company.address, s.company.phone, s.company.email].filter(Boolean).join(" · ")}</div>
          </div>
          <a className="btn" href={`/p/${token}/pdf`}>Download PDF</a>
        </div>
        <h2 style={{ marginTop: 18 }}>{s.title}</h2>
        <p className="small muted">Proposal {s.number} · quotation {q.number} · {new Date(s.date).toLocaleDateString("en-PH", { year: "numeric", month: "long", day: "numeric" })} · prepared for {s.client.contact ? `${s.client.contact}, ` : ""}{s.client.name}</p>
      </div>
      {s.sections.map((sec) => (
        <div key={sec.key} className="card">
          <h2>{sec.title}</h2>
          <div style={{ whiteSpace: "pre-wrap" }}>{sec.body}</div>
          {sec.auto === "PRICING" && (
            <table className="mt-2">
              <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {q.lines.map((l, i) => <tr key={i}><td>{l.name}</td><td className="num">{l.quantity} {l.unit}</td><td className="num">{money(l.unitPrice, "")}</td><td className="num">{money(l.linePrice, "")}</td></tr>)}
                <tr><td colSpan={3}>{q.installationLabel}</td><td className="num">{money(q.installationPrice, "")}</td></tr>
                {q.discountAmount > 0 && <tr><td colSpan={3}>Discount</td><td className="num">−{money(q.discountAmount, "")}</td></tr>}
                <tr><td colSpan={3}>Subtotal</td><td className="num">{money(q.subtotal, "")}</td></tr>
                <tr><td colSpan={3}>VAT {q.vatRate}%</td><td className="num">{money(q.vatAmount, "")}</td></tr>
                <tr><td colSpan={3}><b>Total</b></td><td className="num"><b>{money(q.total, q.currency)}</b></td></tr>
              </tbody>
            </table>
          )}
        </div>
      ))}
      <p className="small muted" style={{ textAlign: "center" }}>To accept or ask questions, reply to the email you received or contact {s.company.phone || s.company.email}.</p>
    </div>
  );
}
