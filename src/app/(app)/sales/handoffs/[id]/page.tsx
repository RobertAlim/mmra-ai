import { and, eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { authorizeProjectAction, decideApprovalAction, updateHandoffAction } from "@/app/actions/approvals";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, KV, PageHeader, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { approvals, projectHandoffs, projects } from "@/db/schema";
import { enforceRoute } from "@/lib/auth";
import { fmtDate, money, parseJson } from "@/lib/util";

export default async function HandoffPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const user = await enforceRoute();
  const h = await db.query.projectHandoffs.findFirst({ where: eq(projectHandoffs.id, id), with: { lead: true } });
  if (!h) notFound();
  const appr = await db.query.approvals.findFirst({ where: and(eq(approvals.type, "PROJECT_ACTIVATION"), eq(approvals.entityId, h.id)) });
  const project = await db.query.projects.findFirst({ where: eq(projects.handoffId, h.id) });
  const customer = parseJson<Record<string, string | null>>(h.customerInfo, {});
  const quote = parseJson<{ number: string; version: number; subtotal: number; discount: number; vat: number; total: number; grossProfit: number; marginPct: number; terms?: Record<string, string> }>(h.approvedQuotation, {} as never);
  const equipment = parseJson<{ description: string; quantity: number; unit: string; purpose: string }[]>(h.equipmentRequirements, []);
  const editable = h.status === "AWAITING_AUTHORIZATION";

  return (
    <>
      <PageHeader title={`Project handoff – ${h.lead.title}`} sub={`Prepared ${fmtDate(h.createdAt)} after owner deal approval`}>
        <StatusBadge status={h.status} />
        <Link className="btn secondary" href={`/sales/leads/${h.leadId}`}>Lead</Link>
        {project && <Link className="btn ok" href={`/cctv/projects/${project.id}`}>Project {project.code}</Link>}
      </PageHeader>
      <Flash sp={sp} />

      <div className="grid g2">
        <div className="card">
          <h2>Customer information</h2>
          <KV entries={Object.entries(customer).map(([k, v]) => [k, v || "—"])} />
          <h2 style={{ marginTop: 14 }}>Approved quotation</h2>
          <KV
            entries={[
              ["Quotation", `${quote.number} v${quote.version}`],
              ["Selling price (ex VAT)", money(quote.subtotal)],
              ["Discount", money(quote.discount)],
              ["VAT", money(quote.vat)],
              ["Total", <b key="t">{money(quote.total)}</b>],
              ["Gross profit", `${money(quote.grossProfit)} (${quote.marginPct}%)`],
              ...Object.entries(quote.terms ?? {}).map(([k, v]) => [k, v || "—"] as [string, string]),
            ]}
          />
        </div>
        <div className="card">
          <h2>Equipment requirements</h2>
          <table><tbody>{equipment.map((e, i) => <tr key={i}><td>{e.description}</td><td className="num">{e.quantity} {e.unit}</td><td className="small muted">{e.purpose}</td></tr>)}</tbody></table>
        </div>
      </div>

      <form action={updateHandoffAction} className="card">
        <input type="hidden" name="handoffId" value={h.id} />
        <h2>Scope, installation, timeline & commitments</h2>
        <Field label="Approved scope"><textarea name="approvedScope" rows={6} defaultValue={h.approvedScope} disabled={!editable} /></Field>
        <Field label="Installation requirements"><textarea name="installationRequirements" rows={4} defaultValue={h.installationRequirements} disabled={!editable} /></Field>
        <div className="grid g2">
          <Field label="Planned start date"><input type="date" name="plannedStartDate" defaultValue={h.plannedStartDate?.toISOString().slice(0, 10)} disabled={!editable} /></Field>
          <Field label="Duration (days)"><input type="number" name="durationDays" defaultValue={h.durationDays} min={1} disabled={!editable} /></Field>
        </div>
        <Field label="Customer commitments"><textarea name="customerCommitments" rows={3} defaultValue={h.customerCommitments} disabled={!editable} /></Field>
        {editable && <SubmitButton className="secondary">Save handoff</SubmitButton>}
      </form>

      {editable && user.permissions.includes("approvals.decide_financial") && (
        <div className="card" style={{ borderColor: "#6b1fb3" }}>
          <h2>Approval 2 – Project activation</h2>
          <p>Authorizing creates the CCTV project, its task plan, and activates the CCTV Project Workforce for it. This cannot be undone from the sales module.</p>
          <form action={authorizeProjectAction} className="row">
            <input type="hidden" name="handoffId" value={h.id} />
            <input name="confirm" placeholder='Type "AUTHORIZE PROJECT"' style={{ width: 260 }} autoComplete="off" />
            <SubmitButton className="authorize" confirm="Authorize project execution now?">AUTHORIZE PROJECT</SubmitButton>
          </form>
          {appr && appr.status !== "APPROVED" && (
            <form action={decideApprovalAction} style={{ marginTop: 14 }}>
              <input type="hidden" name="approvalId" value={appr.id} />
              <input type="hidden" name="back" value={`/sales/handoffs/${h.id}`} />
              <Field label="Or: note for revision / decline"><input name="note" /></Field>
              <div className="row">
                <SubmitButton className="secondary" name="decision" value="REVISION_REQUESTED">Request handoff changes</SubmitButton>
                <SubmitButton className="danger" name="decision" value="REJECTED" confirm="Decline project activation?">Decline activation</SubmitButton>
              </div>
            </form>
          )}
        </div>
      )}
      {editable && !user.permissions.includes("approvals.decide_financial") && <div className="notice">Only the owner can AUTHORIZE PROJECT.</div>}
      {h.authorizedAt && <div className="card">Authorized by {h.authorizedBy} on {fmtDate(h.authorizedAt)}.</div>}
    </>
  );
}
