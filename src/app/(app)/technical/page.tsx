import Link from "next/link";
import { runAnalysisAction } from "@/app/actions/technical";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { INSPECTION_STATUS } from "@/lib/inspections/model";
import { inspectionsAwaitingAnalysis, listReports, REPORT_STATUS } from "@/lib/technical/service";
import { fmtDate } from "@/lib/util";

export const maxDuration = 300; // "Run analysis now" executes the Technical Agent in this request

export default async function TechnicalPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const canRun = hasPermission(user, "technical.validate");
  const [reports, awaiting, all] = await Promise.all([listReports({ status: sp.status || undefined }), inspectionsAwaitingAnalysis(), listReports()]);
  const n = (s: string) => all.filter((r) => r.status === s).length;

  return (
    <>
      <PageHeader title="Technical Assessments" sub="Technical Agent analyses of submitted inspections – validated by a Technical Supervisor before quotation" />
      <Flash sp={sp} />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="label">Awaiting analysis</div><div className="value">{awaiting.length}</div><div className="hint">submitted inspections</div></div>
        <Link href="/technical?status=FOR_VALIDATION" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">Awaiting validation</div><div className="value">{n("FOR_VALIDATION")}</div><div className="hint">needs a supervisor</div></div></Link>
        <Link href="/technical?status=VALIDATED" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">Validated</div><div className="value">{n("VALIDATED")}</div><div className="hint">BOM ready for quotation</div></div></Link>
        <Link href="/technical?status=FAILED" style={{ color: "inherit", textDecoration: "none" }}><div className="stat"><div className="label">Failed</div><div className="value">{n("FAILED")}</div><div className="hint">retry from the inspection</div></div></Link>
      </div>

      {awaiting.length > 0 && (
        <div className="card">
          <h2>Submitted inspections awaiting analysis</h2>
          <p className="small muted">Queued automatically on submission and processed by the scheduler. You can also run it now.</p>
          <div className="overflow-x-auto">
            <table>
              <thead><tr><th>Inspection</th><th>Project</th><th>Submitted</th><th>Status</th><th /></tr></thead>
              <tbody>
                {awaiting.map((i) => (
                  <tr key={i.id}>
                    <td><Link href={`/inspections/${i.id}`}><b>{i.code}</b></Link></td>
                    <td>{i.project.code} – {i.project.name}</td>
                    <td className="small">{i.submittedAt ? fmtDate(i.submittedAt) : "—"}</td>
                    <td><span className={`badge ${INSPECTION_STATUS[i.status]?.tone ?? ""}`}>{INSPECTION_STATUS[i.status]?.label}</span></td>
                    <td className="right">
                      {canRun && (
                        <form action={runAnalysisAction}>
                          <input type="hidden" name="inspectionId" value={i.id} />
                          <input type="hidden" name="back" value="/technical" />
                          <SubmitButton className="small">Run analysis now</SubmitButton>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="row" style={{ marginBottom: 12 }}>
        <Link href="/technical" className={`badge ${!sp.status ? "" : "mute"}`} style={{ textDecoration: "none" }}>Current</Link>
        {["FOR_VALIDATION", "VALIDATED", "FAILED", "SUPERSEDED"].map((s) => (
          <Link key={s} href={`/technical?status=${s}`} className={`badge ${sp.status === s ? "" : "mute"}`} style={{ textDecoration: "none" }}>{REPORT_STATUS[s].label}</Link>
        ))}
      </div>
      <div className="card overflow-x-auto">
        {reports.length === 0 ? (
          <Empty>No technical reports yet. They are created when an inspection is submitted.</Empty>
        ) : (
          <table>
            <thead><tr><th>Report</th><th>Project</th><th>Inspection</th><th>AI</th><th>Status</th><th>Validated</th><th>Created</th></tr></thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td style={{ whiteSpace: "nowrap" }}><Link href={`/technical/${r.id}`}><b>{r.code}</b></Link><div className="small muted">rev {r.revision}</div></td>
                  <td>{r.project.name}<div className="small muted">{r.project.code}{r.project.client ? ` · ${r.project.client.name}` : ""}</div></td>
                  <td className="small">{r.inspection.code} v{r.inspectionVersion}</td>
                  <td className="small">{r.aiStatus.toLowerCase()}</td>
                  <td><span className={`badge ${REPORT_STATUS[r.status]?.tone ?? ""}`}>{REPORT_STATUS[r.status]?.label ?? r.status}</span></td>
                  <td className="small">{r.validatedAt ? `${r.validatedBy?.name ?? ""} · ${fmtDate(r.validatedAt, false)}` : "—"}</td>
                  <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
