import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { customerResponseAction, requestSendAction, updateCommercialsAction } from "@/app/actions/sales";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { proposals } from "@/db/schema";
import { enforceRoute } from "@/lib/auth";
import { proposalLists, quotationLink } from "@/lib/sales/proposals";
import { fmtDate, money, parseJson } from "@/lib/util";

export default async function ProposalPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const user = await enforceRoute();
  const p = await db.query.proposals.findFirst({ where: eq(proposals.id, id), with: { items: true, lead: { with: { company: true, contact: true } } } });
  if (!p) notFound();
  const { specs, assumptions, risks } = proposalLists(p);
  const snap = parseJson<{ warnings?: string[]; markups?: Record<string, number> }>(p.pricingSnapshot, {});
  const hidden = <input type="hidden" name="proposalId" value={p.id} />;

  return (
    <>
      <PageHeader title={`Proposal ${p.number} v${p.version}`} sub={`${p.lead.company?.name ?? p.lead.title} · ${p.lead.contact?.fullName ?? ""} · ${fmtDate(p.createdAt)} · by ${p.generatedBy}`}>
        <StatusBadge status={p.status} />
        <Link className="btn secondary" href={`/sales/leads/${p.leadId}`}>Lead</Link>
        <a className="btn secondary" href={quotationLink(p.id)} target="_blank" rel="noreferrer">Customer quotation view</a>
      </PageHeader>
      <Flash sp={sp} />
      <div className="notice">Legacy lead-based quotes are retired (read only). New quotations and client proposals are created from validated projects under <a href="/quotations">Quotations</a> and <a href="/proposals">Proposals</a>.</div>
      {snap.warnings?.length ? <div className="notice">{snap.warnings.join(" · ")}</div> : null}

      <div className="grid g2">
        <div className="card">
          <h2>Technical proposal</h2>
          <p>{p.designSummary}</p>
          <h3>Technical specifications</h3>
          <ul>{specs.map((s, i) => <li key={i}>{s}</li>)}</ul>
          {assumptions.length > 0 && (<><h3>Assumptions</h3><ul className="small">{assumptions.map((s, i) => <li key={i}>{s}</li>)}</ul></>)}
          {risks.length > 0 && (<><h3>Risks</h3><ul className="small">{risks.map((s, i) => <li key={i}>{s}</li>)}</ul></>)}
        </div>
        <div className="card">
          <h2>Costing (internal)</h2>
          <dl className="kv">
            <dt>Equipment cost</dt><dd>{money(p.equipmentCost)}</dd>
            <dt>Installation cost</dt><dd>{money(p.installationCost)}</dd>
            <dt>Equipment price</dt><dd>{money(p.equipmentPrice)}</dd>
            <dt>Installation price</dt><dd>{money(p.installationPrice)}</dd>
            <dt>Discount</dt><dd>{money(p.discount)}</dd>
            <dt>Selling price (ex VAT)</dt><dd><b>{money(p.subtotal)}</b></dd>
            <dt>VAT {p.vatRate}%</dt><dd>{money(p.vatAmount)}</dd>
            <dt>Total</dt><dd><b>{money(p.total)}</b></dd>
            <dt>Estimated gross profit</dt><dd><b>{money(p.grossProfit)}</b> ({p.marginPct}%)</dd>
            <dt>Cameras / cable</dt><dd>{p.cameraCount} / {p.cableMeters} m</dd>
            <dt>Valid until</dt><dd>{fmtDate(p.validUntil, false)}</dd>
          </dl>
          <p className="small muted" style={{ marginTop: 8 }}>Markups used: {Object.entries(snap.markups ?? {}).map(([k, v]) => `${k} ${v}%`).join(", ")}</p>
        </div>
      </div>

      <div className="card">
        <h2>Bill of materials & quotation lines</h2>
        <table>
          <thead><tr><th>Item</th><th>Purpose</th><th className="num">Qty</th><th className="num">Unit cost</th><th className="num">Unit price</th><th className="num">Line cost</th><th className="num">Line price</th></tr></thead>
          <tbody>
            {p.items.map((i) => (
              <tr key={i.id}>
                <td>{i.description}{i.kind === "INSTALLATION" && <span className="badge mute" style={{ marginLeft: 6 }}>installation</span>}</td>
                <td className="small">{i.purpose}</td>
                <td className="num">{i.quantity} {i.unit}</td>
                <td className="num">{money(i.unitCost)}</td>
                <td className="num">{money(i.unitPrice)}</td>
                <td className="num">{money(i.lineCost)}</td>
                <td className="num">{money(i.linePrice)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid g2 no-print">
        {["DRAFT", "REVISION_REQUESTED"].includes(p.status) && (
          <div className="card">
            <h2>Commercial terms {!user.permissions.includes("approvals.decide_financial") && <span className="badge mute">owner only</span>}</h2>
            <form action={updateCommercialsAction}>
              {hidden}
              <Field label="Discount (owner-approved amount, ex VAT)"><input name="discount" type="number" step="0.01" defaultValue={p.discount} disabled={!user.permissions.includes("approvals.decide_financial")} /></Field>
              <Field label="Payment terms"><input name="paymentTerms" defaultValue={p.paymentTerms} disabled={!user.permissions.includes("approvals.decide_financial")} /></Field>
              <Field label="Warranty terms"><input name="warrantyTerms" defaultValue={p.warrantyTerms} disabled={!user.permissions.includes("approvals.decide_financial")} /></Field>
              {user.permissions.includes("approvals.decide_financial") && <SubmitButton className="secondary">Save & reprice</SubmitButton>}
            </form>
          </div>
        )}
        <div className="card">
          <h2>Next step</h2>
          {p.status === "DRAFT" && (
            <form action={requestSendAction}>{hidden}<p className="small">Sending requires approval (configurable in Settings). The customer receives a link to the quotation – costs and margins are never shown.</p><SubmitButton>Request approval to send</SubmitButton></form>
          )}
          {p.status === "PENDING_SEND_APPROVAL" && <p>Awaiting approval to send. <Link href="/sales/approvals">Sales approvals →</Link></p>}
          {p.status === "REVISION_REQUESTED" && <p>Revisions were requested. Generate a new version from the lead page (add revision notes), or adjust commercial terms.</p>}
          {p.status === "SENT" && (
            <form action={customerResponseAction}>
              {hidden}
              <p className="small">Sent {fmtDate(p.sentAt)}. Record the customer&apos;s answer. Acceptance does not commit MMRA – the deal still needs owner approval.</p>
              <Field label="Note"><input name="note" /></Field>
              <div className="row">
                <SubmitButton className="ok" name="response" value="accepted">Customer accepted</SubmitButton>
                <SubmitButton className="danger" name="response" value="declined">Customer declined</SubmitButton>
              </div>
            </form>
          )}
          {p.status === "CUSTOMER_ACCEPTED" && <p>Customer accepted. <Link href={`/sales/leads/${p.leadId}`}>Submit the deal for owner approval →</Link></p>}
          {["SUPERSEDED", "CUSTOMER_DECLINED"].includes(p.status) && <p className="muted">No further action.</p>}
        </div>
      </div>
    </>
  );
}
