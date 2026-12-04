import { AlertTriangle, FileDown, Sparkles } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { clientResponseAction, recipientAction, redraftSectionAction, saveSectionAction, sendProposalAction, submitProposalAction, withdrawProposalAction } from "@/app/actions/proposals";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { getProposal, PROPOSAL_STATUS, shareLink } from "@/lib/proposals/service";
import { PENDING_MARK } from "@/lib/proposals/template";
import { fmtDate } from "@/lib/util";

export const maxDuration = 120; // AI redraft runs in this request

const SOURCE: Record<string, { label: string; tone: string }> = {
  TEMPLATE: { label: "template", tone: "mute" },
  AUTO: { label: "from approved data", tone: "ok" },
  AI: { label: "AI draft – review", tone: "warn" },
  EDITED: { label: "edited", tone: "" },
  PENDING: { label: "to be written", tone: "bad" },
};

export default async function ProposalPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const d = await getProposal(id);
  if (!d) notFound();
  const { p, sections, contacts, blockers } = d;
  const canEdit = d.editable && hasPermission(user, "proposals.manage");
  const canSend = hasPermission(user, "proposals.manage") || hasPermission(user, "communications.send");
  const q = p.quotation;
  const st = PROPOSAL_STATUS[p.status];
  const h = (
    <>
      <input type="hidden" name="proposalId" value={p.id} />
      <input type="hidden" name="version" value={p.version} />
    </>
  );

  return (
    <>
      <PageHeader title={`${p.number} – ${p.title}`} sub={`${p.project.code} · ${p.project.name} · quotation ${q.number} (${q.currency} ${q.total.toLocaleString("en-PH", { minimumFractionDigits: 2 })}) · revision ${p.revision}${p.template ? ` · template “${p.template.name}”` : ""}`}>
        <span className={`badge ${st?.tone ?? ""}`}>{st?.label ?? p.status}</span>
        <a className="btn secondary" href={`/api/proposals/${p.id}/pdf`} target="_blank" rel="noreferrer"><FileDown className="size-4" /> {p.archiveSnapshot ? "Approved PDF" : "Preview PDF"}</a>
        <Link className="btn secondary" href={`/quotations/${q.id}`}>Quotation</Link>
        <Link className="btn secondary" href={`/projects/${p.projectId}`}>Project</Link>
      </PageHeader>
      <Flash sp={sp} />

      {p.status === "PENDING_APPROVAL" && <div className="notice">Waiting for the owner’s final release approval{p.approvalId ? <> – <Link href={`/approvals/${p.approvalId}`}>open the approval</Link></> : null}. The proposal is locked.</div>}
      {["REVISION_REQUESTED", "REJECTED"].includes(p.status) && p.decisionNote && <div className="notice"><b>Owner:</b> {p.decisionNote}</div>}
      {p.approvedAt && (
        <div className="card">
          <b>Released by {p.approvedBy?.name ?? "the owner"} on {fmtDate(p.approvedAt)}.</b> This version is frozen.
          <div className="small muted" style={{ marginTop: 4 }}>
            Archive: SHA-256 <code>{p.pdfSha256}</code> · {p.pdfSize ? `${Math.round(p.pdfSize / 1024)} KB` : ""} {p.pdfKey ? `· stored in Cloudflare R2 (${p.pdfKey})` : ""}
            {p.archiveNote && <div>{p.archiveNote}</div>}
          </div>
          {p.sentAt && <div className="small" style={{ marginTop: 6 }}>Sent to {p.sentTo} on {fmtDate(p.sentAt)}{p.viewedAt ? ` · opened online ${fmtDate(p.viewedAt)}` : " · not opened online yet"}.</div>}
          {p.shareToken && p.sentAt && <div className="small muted">Client link: {shareLink(p.shareToken)}</div>}
          {p.respondedAt && <div className="small" style={{ marginTop: 6 }}><b>Client response ({fmtDate(p.respondedAt)}):</b> {p.clientResponse}</div>}
        </div>
      )}

      {canEdit && blockers.length > 0 && (
        <div className="card">
          <h3 className="flex items-center gap-1 text-red-700"><AlertTriangle className="size-4" /> To complete before submitting ({blockers.length})</h3>
          <ul className="list-disc pl-5 text-sm">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
        </div>
      )}
      {canEdit && p.aiStatus !== "COMPLETED" && <p className="small muted">AI drafting: {p.aiStatus.toLowerCase()}{p.aiNote ? ` – ${p.aiNote}` : ""}. Sections marked “to be written” need your text.</p>}

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="space-y-3">
          {sections.map((s) => (
            <div key={s.key} id={`s-${s.key}`} className="card" style={{ marginBottom: 0 }}>
              <div className="row between">
                <h2 style={{ margin: 0 }}>{s.title}</h2>
                <span className="row">
                  <span className={`badge ${SOURCE[s.source]?.tone ?? ""}`}>{s.kind === "AI" && <Sparkles className="inline size-3" />} {SOURCE[s.source]?.label ?? s.source}</span>
                  {canEdit && s.kind === "AI" && (
                    <form action={redraftSectionAction}>{h}<input type="hidden" name="key" value={s.key} /><SubmitButton className="small secondary" confirm="Replace this section with a new AI draft?">Redraft with AI</SubmitButton></form>
                  )}
                </span>
              </div>
              {s.note && <p className="small text-amber-800">{s.note}</p>}
              {canEdit ? (
                <form action={saveSectionAction} className="mt-2">
                  {h}
                  <input type="hidden" name="key" value={s.key} />
                  <Field label="Title"><input name="title" defaultValue={s.title} /></Field>
                  <textarea name="body" defaultValue={s.body} rows={Math.min(18, Math.max(4, s.body.split("\n").length + 2))} style={s.body.includes(PENDING_MARK) ? { borderColor: "#dc2626" } : undefined} />
                  {s.auto === "PRICING" && <p className="small muted">The price table from quotation {q.number} is inserted below this text and cannot be edited here.</p>}
                  <SubmitButton className="small secondary">Save section</SubmitButton>
                </form>
              ) : (
                <div className="mt-2 whitespace-pre-wrap text-sm">{s.body}</div>
              )}
              {s.auto === "PRICING" && (
                <table className="mt-2">
                  <tbody>
                    <tr><td>Equipment</td><td className="num">{q.equipmentPrice.toLocaleString("en-PH", { minimumFractionDigits: 2 })}</td></tr>
                    <tr><td>Installation & commissioning</td><td className="num">{q.installationPrice.toLocaleString("en-PH", { minimumFractionDigits: 2 })}</td></tr>
                    {q.discountAmount > 0 && <tr><td>Discount</td><td className="num">−{q.discountAmount.toLocaleString("en-PH", { minimumFractionDigits: 2 })}</td></tr>}
                    <tr><td>VAT {q.vatRate}%</td><td className="num">{q.vatAmount.toLocaleString("en-PH", { minimumFractionDigits: 2 })}</td></tr>
                    <tr><td><b>Total ({q.currency})</b></td><td className="num"><b>{q.total.toLocaleString("en-PH", { minimumFractionDigits: 2 })}</b></td></tr>
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>

        <div className="space-y-3">
          <form action={recipientAction} className="card" style={{ marginBottom: 0 }}>
            {h}
            <h2>Recipient & cover email</h2>
            <Field label="Client contact">
              <select name="contactId" defaultValue={p.recipientContactId ?? ""} disabled={!canEdit}>
                <option value="">— other —</option>
                {contacts.map((c) => <option key={c.id} value={c.id}>{c.fullName}{c.email ? ` <${c.email}>` : " (no email)"}</option>)}
              </select>
            </Field>
            <Field label="Name"><input name="recipientName" defaultValue={p.recipientName} disabled={!canEdit} /></Field>
            <Field label="Email"><input name="recipientEmail" type="email" defaultValue={p.recipientEmail} disabled={!canEdit} /></Field>
            <Field label="Cover email" hint="The PDF and a private view link are added automatically"><textarea name="coverMessage" rows={9} defaultValue={p.coverMessage} disabled={!canEdit} /></Field>
            {canEdit && <SubmitButton className="small secondary">Save</SubmitButton>}
          </form>

          <div className="card space-y-2" style={{ marginBottom: 0 }}>
            <h2>Next step</h2>
            {canEdit && (
              <form action={submitProposalAction}>{h}<SubmitButton className="ok" disabled={blockers.length > 0} confirm="Submit for the owner's final release approval? The proposal will be locked.">Submit for final approval</SubmitButton></form>
            )}
            {p.status === "PENDING_APPROVAL" && hasPermission(user, "proposals.manage") && <form action={withdrawProposalAction}>{h}<SubmitButton className="secondary">Withdraw submission</SubmitButton></form>}
            {["APPROVED", "SENT"].includes(p.status) && canSend && (
              <form action={sendProposalAction}>
                {h}
                <SubmitButton className={p.status === "APPROVED" ? "ok" : "secondary"} confirm={`Email ${p.number} with the PDF to ${p.recipientEmail}?`}>{p.status === "SENT" ? "Resend to client" : "Send to client"}</SubmitButton>
                <p className="small muted" style={{ marginTop: 4 }}>To {p.recipientName} &lt;{p.recipientEmail}&gt; – owner-approved version only.</p>
              </form>
            )}
            {p.status === "SENT" && canSend && (
              <form action={clientResponseAction} className="space-y-2">
                {h}
                <Field label="Client response" hint="How did the client respond? (e.g. signed copy by email)"><textarea name="note" rows={2} required /></Field>
                <div className="row">
                  <SubmitButton className="ok" name="response" value="accepted" confirm="Record that the client ACCEPTED? The project will await AUTHORIZE PROJECT by the owner.">Client accepted</SubmitButton>
                  <SubmitButton className="secondary" name="response" value="declined">Client declined</SubmitButton>
                </div>
              </form>
            )}
            {p.status === "ACCEPTED" && <p className="small">Accepted – the owner can now use <Link href={`/projects/${p.projectId}`}>AUTHORIZE PROJECT</Link> on the project page.</p>}
            {["DRAFT", "REVISION_REQUESTED"].includes(p.status) && blockers.length > 0 && <p className="small muted">Submission unlocks when the list above is complete.</p>}
          </div>
        </div>
      </div>
    </>
  );
}
