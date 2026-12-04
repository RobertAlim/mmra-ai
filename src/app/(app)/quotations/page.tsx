import Link from "next/link";
import { generateQuotationAction } from "@/app/actions/quotations";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { listQuotations, QUOTE_STATUS } from "@/lib/quotations/service";
import { fmtDate } from "@/lib/util";

export default async function QuotationsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const canManage = hasPermission(user, "quotations.manage");
  const seeCost = hasPermission(user, "pricing.view");
  const [rows, all, validated] = await Promise.all([
    listQuotations({ status: sp.status || undefined }),
    listQuotations(),
    canManage ? db.query.technicalReports.findMany({ where: (t, { eq }) => eq(t.status, "VALIDATED"), with: { project: true } }) : Promise.resolve([]),
  ]);
  const quotedReports = new Set(all.map((q) => q.technicalReportId));
  const waiting = validated.filter((r) => !quotedReports.has(r.id) && !["IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(r.project.status));
  const n = (s: string) => all.filter((q) => q.status === s).length;
  const fmt = (v: number) => v.toLocaleString("en-PH", { minimumFractionDigits: 2 });

  return (
    <>
      <PageHeader title="Quotations" sub="Priced from validated technical BOMs and owner-maintained prices – approved by the owner" />
      <Flash sp={sp} />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Link href="/quotations?status=DRAFT" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">Drafts</div><div className="value">{n("DRAFT") + n("REVISION_REQUESTED")}</div><div className="hint">being prepared</div></div></Link>
        <Link href="/quotations?status=PENDING_APPROVAL" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">Awaiting owner</div><div className="value">{n("PENDING_APPROVAL")}</div><div className="hint">in Approvals</div></div></Link>
        <Link href="/quotations?status=APPROVED" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">Approved</div><div className="value">{n("APPROVED")}</div><div className="hint">ready for proposal</div></div></Link>
        <div className="stat"><div className="label">Validated BOMs not quoted</div><div className="value">{waiting.length}</div><div className="hint">see below</div></div>
      </div>

      {waiting.length > 0 && (
        <div className="card">
          <h2>Validated technical reports without a quotation</h2>
          <p className="small muted">The Quotation Agent prepares these automatically after validation; you can also start one now.</p>
          <table>
            <tbody>
              {waiting.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/technical/${r.id}`}><b>{r.code}</b></Link></td>
                  <td>{r.project.code} – {r.project.name}</td>
                  <td className="small">validated {r.validatedAt ? fmtDate(r.validatedAt, false) : ""}</td>
                  <td className="right">
                    <form action={generateQuotationAction}>
                      <input type="hidden" name="reportId" value={r.id} /><input type="hidden" name="back" value="/quotations" />
                      <SubmitButton className="small">Generate quotation</SubmitButton>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="row" style={{ marginBottom: 12 }}>
        <Link href="/quotations" className={`badge ${!sp.status ? "" : "mute"}`} style={{ textDecoration: "none" }}>Current</Link>
        {Object.entries(QUOTE_STATUS).map(([k, v]) => (
          <Link key={k} href={`/quotations?status=${k}`} className={`badge ${sp.status === k ? "" : "mute"}`} style={{ textDecoration: "none" }}>{v.label}</Link>
        ))}
      </div>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? <Empty>No quotations yet.</Empty> : (
          <table>
            <thead><tr><th>Quotation</th><th>Project</th><th>From</th><th className="num">Total</th>{seeCost && <th className="num">Margin</th>}<th>Status</th><th>Issues</th><th>Created</th></tr></thead>
            <tbody>
              {rows.map((q) => {
                const blockers = JSON.parse(q.blockers) as string[];
                return (
                  <tr key={q.id}>
                    <td style={{ whiteSpace: "nowrap" }}><Link href={`/quotations/${q.id}`}><b>{q.number}</b></Link><div className="small muted">rev {q.revision}</div></td>
                    <td>{q.project.name}<div className="small muted">{q.project.code}{q.project.client ? ` · ${q.project.client.name}` : ""}</div></td>
                    <td className="small">{q.report.code}</td>
                    <td className="num"><b>{q.currency} {fmt(q.total)}</b></td>
                    {seeCost && <td className="num">{q.marginPct}%</td>}
                    <td><span className={`badge ${QUOTE_STATUS[q.status]?.tone ?? ""}`}>{QUOTE_STATUS[q.status]?.label ?? q.status}</span></td>
                    <td className="small">{["DRAFT", "REVISION_REQUESTED"].includes(q.status) ? (blockers.length ? <span className="text-red-700">{blockers.length} to fix</span> : <span className="text-green-700">ready to submit</span>) : "—"}</td>
                    <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(q.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
