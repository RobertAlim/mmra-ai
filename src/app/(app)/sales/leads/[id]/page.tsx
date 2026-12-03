import { eq, sql } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  addNoteAction,
  archiveLeadAction,
  cancelFollowUpAction,
  changeStageAction,
  generateProposalAction,
  introductionAction,
  logInboundAction,
  markWonAction,
  optOutAction,
  qualifyLeadAction,
  recomputeScoreAction,
  researchLeadAction,
  saveRequirementsAction,
  scheduleActivityAction,
  sendMessageAction,
  submitDealAction,
  updateLeadAction,
} from "@/app/actions/sales";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Field, Flash, PageHeader, StageBadge, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { agentUsageLogs } from "@/db/schema";
import { hasPermission, enforceRoute } from "@/lib/auth";
import { projectForLead } from "@/lib/projects";
import { CHANNELS, CONTACT_PERMISSIONS, MANUAL_STAGES, SOURCE_LABEL, STAGE_LABEL } from "@/lib/constants";
import { getSetting } from "@/lib/settings";
import { getLeadFull } from "@/lib/sales/leads";
import { missingForDesign, parseRequirements } from "@/lib/sales/requirements";
import { fmtDate, money, parseJson } from "@/lib/util";

const triVal = (v: boolean | null) => (v === null ? "" : v ? "yes" : "no");

export default async function LeadPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const user = await enforceRoute();
  const lead = await getLeadFull(id);
  if (!lead) notFound();
  const req = parseRequirements(lead.requirements);
  const missing = missingForDesign(req);
  const qual = parseJson<{ need?: string; budget?: string; authority?: string; timeline?: string; summary?: string; missingInfo?: string[]; evidence?: string[] } | null>(lead.qualification, null);
  const breakdown = parseJson<Record<string, number>>(lead.scoreBreakdown, {});
  const pricing = await getSetting("pricing");
  const [cost] = await db.select({ cost: sql<number>`coalesce(sum(${agentUsageLogs.cost}),0)`.mapWith(Number), calls: sql<number>`count(*)`.mapWith(Number) }).from(agentUsageLogs).where(eq(agentUsageLogs.leadId, id));
  const submittable = lead.proposals.filter((p) => ["SENT", "CUSTOMER_ACCEPTED"].includes(p.status));
  const openHandoff = lead.handoffs.find((h) => h.status === "AWAITING_AUTHORIZATION");
  const project = await projectForLead(lead.id);
  const hidden = <input type="hidden" name="leadId" value={lead.id} />;

  return (
    <>
      <PageHeader title={lead.title} sub={`${lead.company?.name ?? "No company"} · ${SOURCE_LABEL[lead.source] ?? lead.source}${lead.sourceDetail ? ` (${lead.sourceDetail})` : ""} · created ${fmtDate(lead.createdAt)}`}>
        <StageBadge stage={lead.stage} />
        <StatusBadge status={lead.priority} />
        <span className="badge">score {lead.score}</span>
        {lead.doNotContact && <span className="badge bad">do not contact</span>}
        {lead.deletedAt && <span className="badge mute">archived</span>}
        {lead.company && hasPermission(user, "clients.view") && <Link className="btn secondary" href={`/clients/${lead.company.id}`}>Client</Link>}
      </PageHeader>
      <Flash sp={sp} />

      <div className="card row no-print">
        <form action={researchLeadAction}>{hidden}<SubmitButton className="secondary">Research</SubmitButton></form>
        <form action={introductionAction}>{hidden}<SubmitButton className="secondary">Send AI introduction</SubmitButton></form>
        <form action={qualifyLeadAction}>{hidden}<SubmitButton className="secondary">Qualify</SubmitButton></form>
        <form action={recomputeScoreAction}>{hidden}<SubmitButton className="secondary">Recompute score</SubmitButton></form>
        <form action={generateProposalAction} className="row">
          {hidden}
          <input name="revisionNotes" placeholder="Revision notes (optional)" style={{ width: 220 }} />
          <SubmitButton>Generate proposal</SubmitButton>
        </form>
        {project ? (
          <Link className="btn secondary" href={`/projects/${project.id}`}>Project {project.code}</Link>
        ) : (
          hasPermission(user, "projects.manage") && <Link className="btn secondary" href={`/projects/new?lead=${lead.id}`}>Create project</Link>
        )}
        {openHandoff && <Link className="btn authorize" href={`/sales/handoffs/${openHandoff.id}`}>Project handoff → AUTHORIZE PROJECT</Link>}
        {hasPermission(user, "approvals.decide_financial") && ["DEAL_APPROVED", "PROJECT_AWAITING_AUTHORIZATION", "PROJECT_ACTIVATED"].includes(lead.stage) && (
          <form action={markWonAction}>{hidden}<SubmitButton className="ok">Mark won</SubmitButton></form>
        )}
      </div>

      <div className="grid g2">
        <div>
          <div className="card">
            <h2>Communication history</h2>
            {lead.messages.length === 0 ? (
              <Empty>No messages yet.</Empty>
            ) : (
              <div className="thread">
                {lead.messages.map((m) => (
                  <div key={m.id} className={`msg ${m.direction === "INBOUND" ? "in" : "out"}`}>
                    <div className="meta">
                      {fmtDate(m.createdAt)} · {m.channel} · {m.direction === "INBOUND" ? "customer" : m.agentKey ?? "staff"} · <StatusBadge status={m.status} />
                      {m.error && <span className="badge bad" title={m.error}>error</span>}
                    </div>
                    {m.subject && <b>{m.subject}</b>}
                    <pre>{m.body}</pre>
                    {m.analysis && m.direction === "INBOUND" && (
                      <div className="small muted" style={{ marginTop: 4 }}>
                        AI: {parseJson<{ intent?: string; interestLevel?: string; summary?: string }>(m.analysis, {}).intent} · {parseJson<{ interestLevel?: string }>(m.analysis, {}).interestLevel} · {parseJson<{ summary?: string }>(m.analysis, {}).summary}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            <details style={{ marginTop: 12 }} className="no-print">
              <summary>Send a message</summary>
              <form action={sendMessageAction} style={{ marginTop: 8 }}>
                {hidden}
                <div className="grid g2">
                  <Field label="Channel"><select name="channel">{CHANNELS.map((c) => <option key={c}>{c}</option>)}</select></Field>
                  <Field label="Subject (email)"><input name="subject" /></Field>
                </div>
                <Field label="Message"><textarea name="body" rows={5} /></Field>
                <p className="small muted">Sent by you directly; opt-outs, permission basis and channel rules still apply.</p>
                <SubmitButton>Send</SubmitButton>
              </form>
            </details>
            <details style={{ marginTop: 8 }} className="no-print">
              <summary>Log a customer response received elsewhere</summary>
              <form action={logInboundAction} style={{ marginTop: 8 }}>
                {hidden}
                <div className="grid g2">
                  <Field label="Received via"><select name="channel"><option value="EMAIL">Email (outside the system)</option><option value="PHONE_LOG">Phone call / in person</option></select></Field>
                  <Field label="Subject"><input name="subject" /></Field>
                </div>
                <Field label="What the customer said (verbatim)"><textarea name="body" rows={4} /></Field>
                <SubmitButton className="secondary">Log response</SubmitButton>
              </form>
            </details>
          </div>

          <div className="card">
            <div className="row between">
              <h2>CCTV requirements</h2>
              {missing.length ? <span className="badge warn">missing: {missing.join(", ")}</span> : <span className="badge ok">ready for design</span>}
            </div>
            <form action={saveRequirementsAction}>
              {hidden}
              <div className="grid g3">
                <Field label="Property type"><input name="propertyType" defaultValue={req.propertyType} placeholder="warehouse, store, house…" /></Field>
                <Field label="Site address"><input name="siteAddress" defaultValue={req.siteAddress} /></Field>
                <Field label="Approx. cameras"><input name="approxCameraCount" type="number" defaultValue={req.approxCameraCount ?? ""} /></Field>
                <Field label="Recording days"><input name="recordingDays" type="number" defaultValue={req.recordingDays ?? ""} /></Field>
                <Field label="Resolution"><input name="resolution" defaultValue={req.resolution} placeholder="e.g. 4MP" /></Field>
                <Field label="Cable (m, approx.)"><input name="approxCableMeters" type="number" defaultValue={req.approxCableMeters ?? ""} /></Field>
                {(["remoteViewing", "nightVision", "audio"] as const).map((k) => (
                  <Field key={k} label={k === "remoteViewing" ? "Remote viewing" : k === "nightVision" ? "Night vision" : "Audio"}>
                    <select name={k} defaultValue={triVal(req[k])}><option value="">unknown</option><option value="yes">yes</option><option value="no">no</option></select>
                  </Field>
                ))}
                <Field label="Existing cabling"><input name="existingCabling" defaultValue={req.existingCabling} /></Field>
                <Field label="Budget range (from customer)"><input name="budgetRange" defaultValue={req.budgetRange} /></Field>
                <Field label="Timeline"><input name="timeline" defaultValue={req.timeline} /></Field>
              </div>
              <Field label="Areas (one per line: name | cameras | indoor/outdoor/mixed | notes)">
                <textarea name="areas" rows={4} defaultValue={req.areas.map((a) => [a.name, a.cameras ?? "", a.environment, a.notes].join(" | ")).join("\n")} />
              </Field>
              <Field label="Notes"><textarea name="notes" rows={2} defaultValue={req.notes} /></Field>
              <SubmitButton className="secondary">Save requirements</SubmitButton>
            </form>
          </div>

          <div className="card">
            <h2>Proposals & quotations</h2>
            {lead.proposals.length === 0 ? (
              <Empty>No proposals yet.</Empty>
            ) : (
              <table>
                <tbody>
                  {lead.proposals.map((p) => (
                    <tr key={p.id}>
                      <td><Link href={`/sales/proposals/${p.id}`}>{p.number}</Link> v{p.version}</td>
                      <td><StatusBadge status={p.status} /></td>
                      <td className="num">{money(p.total)}</td>
                      <td className="num small">GP {money(p.grossProfit)} ({p.marginPct}%)</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {submittable.length > 0 && ["PROPOSAL_SENT", "NEGOTIATION"].includes(lead.stage) && (
              <details style={{ marginTop: 12 }} open={lead.stage === "NEGOTIATION"}>
                <summary>Submit deal for owner approval (Approval 1)</summary>
                <form action={submitDealAction} style={{ marginTop: 8 }}>
                  {hidden}
                  <Field label="Proposal"><select name="proposalId">{submittable.map((p) => <option key={p.id} value={p.id}>{p.number} v{p.version} – {money(p.total)} ({p.status.toLowerCase()})</option>)}</select></Field>
                  <div className="grid g2">
                    <Field label="Payment terms"><input name="paymentTerms" defaultValue={submittable[0].paymentTerms || pricing.defaultPaymentTerms} /></Field>
                    <Field label="Warranty"><input name="warrantyTerms" defaultValue={submittable[0].warrantyTerms || pricing.defaultWarrantyTerms} /></Field>
                    <Field label="Proposed timeline"><input name="proposedTimeline" defaultValue={req.timeline} /></Field>
                    <Field label="Other terms / negotiation notes"><input name="otherTerms" /></Field>
                  </div>
                  <p className="small muted">The AI never finalizes commitments. The owner reviews customer details, requirements, the technical proposal, costs, price, margin, terms and communication history.</p>
                  <SubmitButton>Submit for owner approval</SubmitButton>
                </form>
              </details>
            )}
          </div>
        </div>

        <div>
          <div className="card">
            <h2>Stage</h2>
            {MANUAL_STAGES.includes(lead.stage as never) || ["PROPOSAL_SENT"].includes(lead.stage) ? (
              <form action={changeStageAction} className="row">
                {hidden}
                <select name="stage" defaultValue={lead.stage} style={{ width: 220 }}>
                  {MANUAL_STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
                </select>
                <input name="note" placeholder="Reason / note" style={{ width: 200 }} />
                <SubmitButton className="secondary">Move</SubmitButton>
              </form>
            ) : (
              <p className="small muted">This stage is controlled by the approval workflow.</p>
            )}
            {lead.lostReason && <p className="small">Reason: {lead.lostReason}</p>}
          </div>

          <div className="card">
            <h2>Qualification & score</h2>
            {qual ? (
              <>
                <div className="row">
                  {(["need", "budget", "authority", "timeline"] as const).map((k) => <span key={k} className="badge">{k}: {qual[k]}</span>)}
                  <span className="badge">interest: {lead.interestLevel.toLowerCase()}</span>
                </div>
                <p style={{ marginTop: 8 }}>{qual.summary}</p>
                {qual.missingInfo?.length ? <p className="small">Missing: {qual.missingInfo.join(", ")}</p> : null}
                {qual.evidence?.length ? <details><summary className="small">Evidence</summary><ul className="small">{qual.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul></details> : null}
              </>
            ) : (
              <Empty>Not qualified yet.</Empty>
            )}
            <div className="small muted">Score breakdown: {Object.entries(breakdown).map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}</div>
          </div>

          <div className="card">
            <h2>Research</h2>
            {lead.research ? <pre className="small">{lead.research}</pre> : <Empty>Not researched yet.</Empty>}
            {lead.researchedAt && <div className="small muted">{fmtDate(lead.researchedAt)}</div>}
          </div>

          <div className="card">
            <h2>Follow-ups</h2>
            {lead.followUps.length === 0 ? <Empty>None scheduled.</Empty> : (
              <table>
                <tbody>
                  {lead.followUps.map((f) => (
                    <tr key={f.id}>
                      <td className="small">{f.kind.replaceAll("_", " ").toLowerCase()} #{f.attempt}</td>
                      <td className="small">{fmtDate(f.dueAt)}</td>
                      <td><StatusBadge status={f.status} /></td>
                      <td className="small muted">{f.outcome || f.note}</td>
                      <td>
                        {f.status === "PENDING" && (
                          <form action={cancelFollowUpAction}>
                            <input type="hidden" name="followUpId" value={f.id} />
                            <input type="hidden" name="back" value={`/sales/leads/${lead.id}`} />
                            <SubmitButton className="secondary small">Cancel</SubmitButton>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <form action={scheduleActivityAction} className="row" style={{ marginTop: 8 }}>
              {hidden}
              <input type="datetime-local" name="dueAt" style={{ width: 200 }} />
              <input name="note" placeholder="Next sales activity" style={{ width: 200 }} />
              <SubmitButton className="secondary small">Schedule</SubmitButton>
            </form>
          </div>

          <details className="card">
            <summary>Customer profile & contact permission</summary>
            <form action={updateLeadAction} style={{ marginTop: 10 }}>
              {hidden}
              <div className="grid g2">
                <Field label="Lead title"><input name="title" defaultValue={lead.title} /></Field>
                <Field label="Priority"><select name="priority" defaultValue={lead.priority}><option>HIGH</option><option>MEDIUM</option><option>LOW</option></select></Field>
                <Field label="Company"><input name="companyName" defaultValue={lead.company?.name} /></Field>
                <Field label="Industry"><input name="industry" defaultValue={lead.company?.industry} /></Field>
                <Field label="Website"><input name="website" defaultValue={lead.company?.website} /></Field>
                <Field label="City"><input name="city" defaultValue={lead.company?.city} /></Field>
                <Field label="Address"><input name="address" defaultValue={lead.company?.address} /></Field>
                <Field label="Estimated value"><input name="estimatedValue" type="number" step="0.01" defaultValue={lead.estimatedValue ?? ""} /></Field>
                <Field label="Contact"><input name="contactName" defaultValue={lead.contact?.fullName} /></Field>
                <Field label="Position"><input name="position" defaultValue={lead.contact?.position} /></Field>
                <Field label="Email"><input name="email" defaultValue={lead.contact?.email} /></Field>
                <Field label="Phone"><input name="phone" defaultValue={lead.contact?.phone} /></Field>
                <Field label="Source detail"><input name="sourceDetail" defaultValue={lead.sourceDetail} /></Field>
                <Field label="Permission basis">
                  <select name="contactPermission" defaultValue={lead.contactPermission}>{CONTACT_PERMISSIONS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
                </Field>
              </div>
              <Field label="Permission evidence"><textarea name="permissionEvidence" rows={2} defaultValue={lead.permissionEvidence} /></Field>
              <SubmitButton className="secondary">Save</SubmitButton>
            </form>
            {hasPermission(user, "leads.manage") && (
              <form action={archiveLeadAction} className="row" style={{ marginTop: 12 }}>
                {hidden}
                {lead.deletedAt ? (
                  <SubmitButton className="secondary small" name="op" value="restore">Restore lead</SubmitButton>
                ) : (
                  <>
                    <input name="reason" placeholder="Reason to archive (duplicate, spam…)" style={{ width: 260 }} />
                    <SubmitButton className="secondary small" name="op" value="archive" confirm="Archive this lead? It will be hidden from lists and follow-ups stop.">Archive lead</SubmitButton>
                  </>
                )}
              </form>
            )}
            {!lead.doNotContact && (
              <form action={optOutAction} className="row" style={{ marginTop: 12 }}>
                {hidden}
                <input name="reason" placeholder="Reason (e.g. customer asked by phone)" style={{ width: 260 }} />
                <SubmitButton className="danger small" confirm="Stop all contact with this lead on every channel?">Do not contact</SubmitButton>
              </form>
            )}
            <p className="small muted" style={{ marginTop: 8 }}>
              Assigned agent: {lead.assignedAgentKey ?? "—"} · AI cost for this lead: {Number(cost.cost).toFixed(4)} ({cost.calls} calls) · Campaign: {lead.campaign?.name ?? "—"}
            </p>
          </details>

          <div className="card">
            <h2>Activity</h2>
            <form action={addNoteAction} className="row" style={{ marginBottom: 8 }}>
              {hidden}
              <select name="type" style={{ width: 110 }}><option>NOTE</option><option>CALL</option><option>MEETING</option></select>
              <input name="content" placeholder="Add a note, call or meeting summary" style={{ flex: 1, width: "auto" }} />
              <SubmitButton className="secondary small">Add</SubmitButton>
            </form>
            <ul className="timeline">
              {lead.activities.map((a) => (
                <li key={a.id} className="small">
                  <span className="muted">{fmtDate(a.createdAt)}</span> <span className="badge mute">{a.type.toLowerCase().replace("_", " ")}</span> {a.content}
                  {a.agentKey && <span className="muted"> – {a.agentKey}</span>}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </>
  );
}
