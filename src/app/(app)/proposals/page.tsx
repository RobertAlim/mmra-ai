import Link from "next/link";
import { generateProposalFromQuotationAction } from "@/app/actions/proposals";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { approvedQuotationsWithoutProposal, listProposals, PROPOSAL_STATUS } from "@/lib/proposals/service";
import { fmtDate } from "@/lib/util";

export default async function ProposalsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const canManage = hasPermission(user, "proposals.manage");
  const [rows, all, waiting] = await Promise.all([listProposals({ status: sp.status || undefined }), listProposals(), canManage ? approvedQuotationsWithoutProposal() : Promise.resolve([])]);
  const n = (s: string) => all.filter((p) => p.status === s).length;

  return (
    <>
      <PageHeader title="Client proposals" sub="Built from owner-approved quotations · released only after the owner’s final approval">
        {canManage && <Link className="btn secondary" href="/proposals/templates">Templates</Link>}
      </PageHeader>
      <Flash sp={sp} />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Link href="/proposals?status=DRAFT" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">Drafts</div><div className="value">{n("DRAFT") + n("REVISION_REQUESTED")}</div><div className="hint">being prepared</div></div></Link>
        <Link href="/proposals?status=PENDING_APPROVAL" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">Awaiting owner release</div><div className="value">{n("PENDING_APPROVAL")}</div><div className="hint">in Approvals</div></div></Link>
        <Link href="/proposals?status=SENT" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">With clients</div><div className="value">{n("APPROVED") + n("SENT")}</div><div className="hint">approved / sent</div></div></Link>
        <Link href="/proposals?status=ACCEPTED" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">Accepted</div><div className="value">{n("ACCEPTED")}</div><div className="hint">awaiting / authorized</div></div></Link>
      </div>

      {waiting.length > 0 && (
        <div className="card">
          <h2>Approved quotations without a proposal</h2>
          <p className="small muted">The Proposal Agent drafts these automatically after quotation approval; you can also start one now.</p>
          <table>
            <tbody>
              {waiting.map((q) => (
                <tr key={q.id}>
                  <td><Link href={`/quotations/${q.id}`}><b>{q.number}</b></Link></td>
                  <td>{q.project.code} – {q.project.name}</td>
                  <td className="small">valid until {q.validUntil}</td>
                  <td className="right">
                    <form action={generateProposalFromQuotationAction}>
                      <input type="hidden" name="quotationId" value={q.id} /><input type="hidden" name="back" value="/proposals" />
                      <SubmitButton className="small">Prepare proposal</SubmitButton>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="row" style={{ marginBottom: 12 }}>
        <Link href="/proposals" className={`badge ${!sp.status ? "" : "mute"}`} style={{ textDecoration: "none" }}>Current</Link>
        {Object.entries(PROPOSAL_STATUS).map(([k, v]) => (
          <Link key={k} href={`/proposals?status=${k}`} className={`badge ${sp.status === k ? "" : "mute"}`} style={{ textDecoration: "none" }}>{v.label}</Link>
        ))}
      </div>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? <Empty>No proposals yet.</Empty> : (
          <table>
            <thead><tr><th>Proposal</th><th>Project</th><th>Quotation</th><th>Recipient</th><th>Status</th><th>Updated</th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td style={{ whiteSpace: "nowrap" }}><Link href={`/proposals/${p.id}`}><b>{p.number}</b></Link><div className="small muted">rev {p.revision}</div></td>
                  <td>{p.project.name}<div className="small muted">{p.project.code}{p.project.client ? ` · ${p.project.client.name}` : ""}</div></td>
                  <td className="small">{p.quotation.number} · {p.quotation.currency} {p.quotation.total.toLocaleString("en-PH", { minimumFractionDigits: 2 })}</td>
                  <td className="small">{p.recipientName || "—"}<div className="muted">{p.recipientEmail}</div></td>
                  <td><span className={`badge ${PROPOSAL_STATUS[p.status]?.tone ?? ""}`}>{PROPOSAL_STATUS[p.status]?.label ?? p.status}</span></td>
                  <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(p.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
