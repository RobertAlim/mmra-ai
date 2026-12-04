import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { AlertCircle, CheckCircle2, Sparkles } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  addProjectNoteAction,
  archiveProjectAction,
  assignProjectAction,
  changeProjectStatusAction,
  intakeRequirementsAction,
  saveRequirementsAction,
  updateProjectAction,
} from "@/app/actions/projects";
import { updateTaskAction } from "@/app/actions/workforce";
import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Empty, Field, Flash, KV, PageHeader, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { clientContacts, clients, projectActivities, projects, proposals, tasks } from "@/db/schema";
import { aiConfigured } from "@/lib/ai/provider";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { projectRequirementsView } from "@/lib/project-requirements";
import { ESTABLISHMENT_TYPES, MANUAL_PROJECT_STATUSES, PROJECT_STATUS, PROJECT_STATUSES } from "@/lib/projects";
import { INSPECTION_STATUS } from "@/lib/inspections/model";
import { inspectionsForProject } from "@/lib/inspections/service";
import { QUOTE_STATUS, quotationsForProject } from "@/lib/quotations/service";
import { PROPOSAL_STATUS, proposalsForProject } from "@/lib/proposals/service";
import { authorizeProjectExecutionAction } from "@/app/actions/proposals";
import { usersWithRole } from "@/lib/users";
import { fmtDate, money } from "@/lib/util";

const WORKFLOW = [
  "Lead / requirements",
  "Project created",
  "Site inspection",
  "Inspection submitted",
  "Technical analysis",
  "Technical validation",
  "Validated BOM",
  "Quotation",
  "Owner approval",
  "Proposal",
  "Final approval",
  "Client communication",
];
const STEP_BY_STATUS: Record<string, number> = { PLANNING: 2, SITE_INSPECTION: 3, TECHNICAL_DESIGN: 5, QUOTATION: 8, PROPOSAL: 10, AWAITING_AUTHORIZATION: 11, IN_PROGRESS: 12, COMPLETED: 12 };
const tri = (v: boolean | null) => (v === null ? "" : v ? "yes" : "no");

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const p = await db.query.projects.findFirst({ where: eq(projects.id, id), with: { client: true, lead: true, technician: true, sales: true, siteContact: true, handoff: true } });
  if (!p) notFound();
  const canManage = hasPermission(user, "projects.manage");
  if (p.deletedAt && !canManage) notFound();
  if (!hasPermission(user, "projects.view") && p.assignedTechnicianId !== user.id) notFound();

  const editable = canManage && !p.deletedAt;
  const canAssign = hasPermission(user, "projects.assign") && !p.deletedAt;
  const canRequirements = hasPermission(user, "projects.manage", "leads.manage") && !p.deletedAt;
  const seeMoney = hasPermission(user, "quotations.view");
  const canInspections = hasPermission(user, "inspections.view", "inspections.manage", "inspections.edit_assigned");
  const canStartInspection =
    !p.deletedAt && !["IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(p.status) && (hasPermission(user, "inspections.manage") || (hasPermission(user, "inspections.edit_assigned") && p.assignedTechnicianId === user.id));
  const [acts, taskList, quotes, techs, sales, clientList, contacts, reqView, inspections] = await Promise.all([
    db.query.projectActivities.findMany({ where: eq(projectActivities.projectId, id), orderBy: desc(projectActivities.createdAt), limit: 100 }),
    db.query.tasks.findMany({ where: eq(tasks.projectId, id), orderBy: asc(tasks.dueAt) }),
    seeMoney && p.leadId ? db.query.proposals.findMany({ where: eq(proposals.leadId, p.leadId), orderBy: desc(proposals.createdAt) }) : Promise.resolve([]),
    canAssign ? usersWithRole("TECHNICIAN") : Promise.resolve([]),
    canAssign ? usersWithRole("SALES") : Promise.resolve([]),
    editable ? db.query.clients.findMany({ where: isNull(clients.deletedAt), orderBy: asc(clients.name), limit: 500 }) : Promise.resolve([]),
    p.clientId ? db.query.clientContacts.findMany({ where: and(eq(clientContacts.clientId, p.clientId), isNull(clientContacts.deletedAt)), orderBy: desc(clientContacts.isPrimary) }) : Promise.resolve([]),
    projectRequirementsView(p.id),
    canInspections ? inspectionsForProject(user, p.id) : Promise.resolve([]),
  ]);
  const projectQuotes = hasPermission(user, "quotations.view") ? (await quotationsForProject(p.id)).filter((x) => x.status !== "SUPERSEDED") : [];
  const projectProposals = hasPermission(user, "proposals.view") ? (await proposalsForProject(p.id)).filter((x) => x.status !== "SUPERSEDED") : [];
  const acceptedProposal = projectProposals.find((x) => x.status === "ACCEPTED");
  const canAuthorize = !p.handoff && p.status === "AWAITING_AUTHORIZATION" && !!acceptedProposal && hasPermission(user, "approvals.decide_financial");
  const { req, missing } = reqView;
  const status = PROJECT_STATUS[p.status];
  const step = STEP_BY_STATUS[p.status] ?? 1;
  const hidden = <input type="hidden" name="projectId" value={p.id} />;

  return (
    <>
      <PageHeader title={`${p.code} – ${p.name}`} sub={`${p.client?.name ?? "No client"}${p.location ? ` · ${p.location}` : ""}${p.establishmentType ? ` · ${p.establishmentType}` : ""}`}>
        {p.deletedAt && <Badge variant="gray">Archived</Badge>}
        <Badge variant={p.status === "IN_PROGRESS" ? "blue" : "default"}>{status?.label ?? p.status}</Badge>
        {p.priority !== "NORMAL" && <Badge variant={p.priority === "LOW" ? "gray" : "red"}>{p.priority.toLowerCase()} priority</Badge>}
        {p.client && hasPermission(user, "clients.view") && <Link className="btn secondary" href={`/clients/${p.client.id}`}>Client</Link>}
        {p.lead && hasPermission(user, "leads.view") && <Link className="btn secondary" href={`/sales/leads/${p.lead.id}`}>Lead</Link>}
        {p.handoff && hasPermission(user, "approvals.view") && <Link className="btn secondary" href={`/sales/handoffs/${p.handoff.id}`}>Handoff</Link>}
      </PageHeader>
      <Flash sp={sp} />

      <div className="card">
        <div className="row between" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>Workflow</h2>
          <span className="small muted">Current stage: step {step} of 12 (stage only – completed work is shown in the activity history)</span>
        </div>
        <Progress value={(step / 12) * 100} />
        <ol className="mt-3 grid grid-cols-2 gap-1 text-xs md:grid-cols-4 xl:grid-cols-6">
          {WORKFLOW.map((w, i) => (
            <li key={w} className={i + 1 === step ? "rounded-md bg-lime-100 px-1.5 font-semibold text-lime-900" : i + 1 < step ? "text-neutral-600" : "text-neutral-400"}>
              {i + 1}. {w}
              {i + 1 === step && " ← current"}
            </li>
          ))}
        </ol>
        {p.executionAuthorizedAt && <p className="small" style={{ marginTop: 8 }}>Execution authorized by {p.executionAuthorizedBy} on {fmtDate(p.executionAuthorizedAt)}.</p>}
      </div>

      {canInspections && (
        <div className="card">
          <div className="row between">
            <h2 style={{ margin: 0 }}>Site inspections</h2>
            {canStartInspection && <Link className="btn small" href={`/inspections/new?project=${p.id}`}>Start inspection</Link>}
          </div>
          {inspections.length === 0 ? (
            <p className="muted small" style={{ marginTop: 8 }}>No inspection yet.</p>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table>
                <thead><tr><th>Inspection</th><th>Type</th><th>Date</th><th>Technician</th><th>Status</th><th>Updated</th></tr></thead>
                <tbody>
                  {inspections.map((i) => (
                    <tr key={i.id}>
                      <td><Link href={`/inspections/${i.id}`}><b>{i.code}</b></Link></td>
                      <td className="small">{i.inspectionType.toLowerCase()}</td>
                      <td className="small">{i.inspectionDate || "—"}</td>
                      <td className="small">{i.technician?.name ?? "—"}</td>
                      <td><span className={`badge ${INSPECTION_STATUS[i.status]?.tone ?? ""}`}>{INSPECTION_STATUS[i.status]?.label ?? i.status}</span></td>
                      <td className="small muted">{fmtDate(i.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {canAuthorize && (
        <form action={authorizeProjectExecutionAction} className="card" style={{ borderColor: "#84cc16" }}>
          <input type="hidden" name="projectId" value={p.id} />
          <h2>AUTHORIZE PROJECT</h2>
          <p className="small">The client accepted proposal <Link href={`/proposals/${acceptedProposal!.id}`}>{acceptedProposal!.number}</Link>. Authorizing starts execution and creates the installation task list. This is the only way a project becomes active.</p>
          <div className="row">
            <label className="field" style={{ margin: 0 }}>Planned start <input type="date" name="startDate" required /></label>
            <label className="field" style={{ margin: 0 }}>Duration (days) <input type="number" name="durationDays" min={1} max={365} required style={{ width: 110 }} /></label>
            <SubmitButton className="ok" confirm="AUTHORIZE PROJECT now? Execution will start.">AUTHORIZE PROJECT</SubmitButton>
          </div>
        </form>
      )}

      {projectProposals.length > 0 && (
        <div className="card">
          <h2>Client proposals</h2>
          <table>
            <tbody>
              {projectProposals.map((x) => (
                <tr key={x.id}>
                  <td><Link href={`/proposals/${x.id}`}><b>{x.number}</b></Link> <span className="small muted">rev {x.revision}</span></td>
                  <td className="small">{x.recipientName} {x.recipientEmail && `<${x.recipientEmail}>`}</td>
                  <td><span className={`badge ${PROPOSAL_STATUS[x.status]?.tone ?? ""}`}>{PROPOSAL_STATUS[x.status]?.label ?? x.status}</span></td>
                  <td className="small muted">{fmtDate(x.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {projectQuotes.length > 0 && (
        <div className="card">
          <h2>Quotations</h2>
          <table>
            <tbody>
              {projectQuotes.map((x) => (
                <tr key={x.id}>
                  <td><Link href={`/quotations/${x.id}`}><b>{x.number}</b></Link> <span className="small muted">rev {x.revision}</span></td>
                  <td className="num">{x.currency} {x.total.toLocaleString("en-PH", { minimumFractionDigits: 2 })}</td>
                  <td><span className={`badge ${QUOTE_STATUS[x.status]?.tone ?? ""}`}>{QUOTE_STATUS[x.status]?.label ?? x.status}</span></td>
                  <td className="small muted">{fmtDate(x.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Client requirements */}
      <div className="card">
        <div className="row between">
          <h2 style={{ margin: 0 }}>Client requirements</h2>
          {missing.length ? (
            <span className="flex items-center gap-1 text-sm text-amber-700"><AlertCircle className="size-4" /> {missing.length} item(s) missing</span>
          ) : (
            <span className="flex items-center gap-1 text-sm text-green-700"><CheckCircle2 className="size-4" /> Core requirements captured</span>
          )}
        </div>
        {missing.length > 0 && (
          <div className="notice" style={{ marginTop: 10 }}>
            <b>Still needed from the client:</b> {missing.join(" · ")}
          </div>
        )}
        <p className="small muted" style={{ marginTop: 6 }}>{p.requirementsUpdatedAt ? `Last updated ${fmtDate(p.requirementsUpdatedAt)}` : "Not yet recorded"}</p>

        {canRequirements && (
          <details className="rounded-xl border border-lime-200 bg-lime-50/60 p-3" style={{ margin: "10px 0" }}>
            <summary className="flex items-center gap-2"><Sparkles className="size-4 text-lime-700" /> Structure a client request with the Sales Agent</summary>
            <form action={intakeRequirementsAction} style={{ marginTop: 8 }}>
              {hidden}
              <Field label="Paste the client's message, email or call notes" hint="The agent records only what the client stated and lists everything still unknown. Existing values are kept.">
                <textarea name="clientText" rows={4} placeholder="e.g. We need 100 CCTV cameras for our school in Pasay City, indoor and outdoor, 1080p, 7 days of recording, and we want to expand later." />
              </Field>
              {aiConfigured() ? <SubmitButton className="small">Structure requirements</SubmitButton> : <p className="small text-red-700">AI provider key is not configured – enter requirements manually below.</p>}
            </form>
          </details>
        )}

        <form action={saveRequirementsAction}>
          {hidden}
          <fieldset disabled={!canRequirements} className="contents">
            <div className="grid g4">
              <Field label="Establishment type"><input name="propertyType" defaultValue={req.propertyType} placeholder={p.establishmentType || "e.g. School"} /></Field>
              <Field label="Site address / location"><input name="siteAddress" defaultValue={req.siteAddress} placeholder={p.location} /></Field>
              <Field label="Initial number of cameras"><input name="approxCameraCount" type="number" min={0} defaultValue={req.approxCameraCount ?? ""} /></Field>
              <Field label="Indoor / outdoor">
                <select name="coverage" defaultValue={req.coverage}><option value="">unknown</option><option value="indoor">Indoor</option><option value="outdoor">Outdoor</option><option value="both">Indoor & outdoor</option></select>
              </Field>
              <Field label="Resolution"><input name="resolution" defaultValue={req.resolution} placeholder="e.g. 1080p / 4MP" /></Field>
              <Field label="Recording retention (days)"><input name="recordingDays" type="number" min={0} defaultValue={req.recordingDays ?? ""} /></Field>
              <Field label="Mobile monitoring">
                <select name="remoteViewing" defaultValue={tri(req.remoteViewing)}><option value="">unknown</option><option value="yes">yes</option><option value="no">no</option></select>
              </Field>
              <Field label="Night vision">
                <select name="nightVision" defaultValue={tri(req.nightVision)}><option value="">unknown</option><option value="yes">yes</option><option value="no">no</option></select>
              </Field>
              <Field label="Backup power (UPS)">
                <select name="backupPower" defaultValue={tri(req.backupPower)}><option value="">unknown</option><option value="yes">yes</option><option value="no">no</option></select>
              </Field>
              <Field label="Backup duration (hours)"><input name="backupHours" type="number" min={0} step="0.5" defaultValue={req.backupHours ?? ""} /></Field>
              <Field label="Expandable system">
                <select name="expandable" defaultValue={tri(req.expandable)}><option value="">unknown</option><option value="yes">yes</option><option value="no">no</option></select>
              </Field>
              <Field label="Audio">
                <select name="audio" defaultValue={tri(req.audio)}><option value="">unknown</option><option value="yes">yes</option><option value="no">no</option></select>
              </Field>
              <Field label="Existing cabling"><input name="existingCabling" defaultValue={req.existingCabling} /></Field>
              <Field label="Approx. cable (m) – client estimate"><input name="approxCableMeters" type="number" min={0} defaultValue={req.approxCableMeters ?? ""} /></Field>
              <Field label="Budget range (client)"><input name="budgetRange" defaultValue={req.budgetRange} /></Field>
              <Field label="Timeline"><input name="timeline" defaultValue={req.timeline} /></Field>
            </div>
            <Field label="Areas (one per line: name | cameras | indoor/outdoor/mixed | notes)">
              <textarea name="areas" rows={3} defaultValue={req.areas.map((a) => [a.name, a.cameras ?? "", a.environment, a.notes].join(" | ")).join("\n")} />
            </Field>
            <Field label="Other notes"><textarea name="notes" rows={2} defaultValue={req.notes} /></Field>
            {canRequirements && <SubmitButton className="secondary small">Save requirements</SubmitButton>}
          </fieldset>
        </form>
        <p className="small muted" style={{ marginTop: 6 }}>These are the client&apos;s stated requirements. Actual measurements come from the site inspection (Phase 3).</p>
      </div>

      <div className="grid g2">
        <div>
          <div className="card">
            <h2>Project details</h2>
            {editable ? (
              <form action={updateProjectAction}>
                {hidden}
                <div className="grid g2">
                  <Field label="Name"><input name="name" defaultValue={p.name} required /></Field>
                  <Field label="Priority">
                    <select name="priority" defaultValue={p.priority}><option>LOW</option><option>NORMAL</option><option>HIGH</option><option>URGENT</option></select>
                  </Field>
                  <Field label="Client">
                    <select name="clientId" defaultValue={p.clientId ?? ""}>
                      <option value="">No client</option>
                      {clientList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Site contact" hint="Contacts of the selected client">
                    <select name="siteContactId" defaultValue={p.siteContactId ?? ""}>
                      <option value="">—</option>
                      {contacts.map((c) => <option key={c.id} value={c.id}>{c.fullName}{c.isPrimary ? " (primary)" : ""}</option>)}
                    </select>
                  </Field>
                  <Field label="Location"><input name="location" defaultValue={p.location} /></Field>
                  <Field label="Establishment type">
                    <select name="establishmentType" defaultValue={p.establishmentType}>
                      <option value="">—</option>
                      {ESTABLISHMENT_TYPES.map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </Field>
                </div>
                <Field label="Description"><textarea name="description" rows={3} defaultValue={p.description} /></Field>
                <SubmitButton className="secondary small">Save details</SubmitButton>
              </form>
            ) : (
              <KV
                entries={[
                  ["Location", p.location || "—"],
                  ["Establishment", p.establishmentType || "—"],
                  ["Site contact", p.siteContact ? `${p.siteContact.fullName}${p.siteContact.phone ? ` · ${p.siteContact.phone}` : ""}` : "—"],
                  ["Description", <pre key="d">{p.description || "—"}</pre>],
                ]}
              />
            )}
          </div>

          {seeMoney && (
            <div className="card">
              <h2>Quotations</h2>
              {quotes.length === 0 ? <Empty>No quotations yet.</Empty> : (
                <table>
                  <tbody>
                    {quotes.map((q) => (
                      <tr key={q.id}><td><Link href={`/sales/proposals/${q.id}`}>{q.number}</Link> v{q.version}</td><td><StatusBadge status={q.status} /></td><td className="num">{money(q.total)}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
              {p.contractValue !== null && <p className="small muted" style={{ marginTop: 8 }}>Approved contract value (ex VAT): {money(p.contractValue)}</p>}
            </div>
          )}

          <div className="card">
            <h2>Tasks</h2>
            {taskList.length === 0 ? <Empty>No tasks.</Empty> : (
              <table>
                <tbody>
                  {taskList.map((t) => (
                    <tr key={t.id}>
                      <td>{t.title}</td>
                      <td className="small">{t.assigneeAgentKey ?? ""}</td>
                      <td className="small">{fmtDate(t.dueAt, false)}</td>
                      <td><StatusBadge status={t.status} /></td>
                      <td>
                        {hasPermission(user, "tasks.manage") && !["DONE", "CANCELLED"].includes(t.status) && (
                          <form action={updateTaskAction}>
                            <input type="hidden" name="taskId" value={t.id} />
                            <input type="hidden" name="back" value={`/projects/${p.id}`} />
                            <SubmitButton className="ok small" name="status" value="DONE">Done</SubmitButton>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {p.plan && (
            <div className="card">
              <h2>Execution plan</h2>
              <pre>{p.plan}</pre>
            </div>
          )}
        </div>

        <div>
          {editable && (
            <div className="card">
              <h2>Status</h2>
              {MANUAL_PROJECT_STATUSES.includes(p.status as never) ? (
                <form action={changeProjectStatusAction} className="row">
                  {hidden}
                  <select name="status" defaultValue={p.status} style={{ maxWidth: 220 }}>
                    {PROJECT_STATUSES.filter((s) => MANUAL_PROJECT_STATUSES.includes(s.key)).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </select>
                  <input name="note" placeholder="Note" style={{ maxWidth: 220 }} />
                  <SubmitButton className="secondary small">Update</SubmitButton>
                </form>
              ) : (
                <p className="small muted">This status is controlled by the approval workflow (deal approval and AUTHORIZE PROJECT).</p>
              )}
            </div>
          )}

          <div className="card">
            <h2>Team</h2>
            {canAssign ? (
              <form action={assignProjectAction}>
                {hidden}
                <div className="grid g2">
                  <Field label="Technician">
                    <select name="assignedTechnicianId" defaultValue={p.assignedTechnicianId ?? ""}>
                      <option value="">Unassigned</option>
                      {techs.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Sales owner">
                    <select name="assignedSalesId" defaultValue={p.assignedSalesId ?? ""}>
                      <option value="">Unassigned</option>
                      {sales.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  </Field>
                </div>
                {techs.length === 0 && <p className="small muted">No users with the Technician role yet – add them in Users &amp; roles.</p>}
                <SubmitButton className="secondary small">Save assignments</SubmitButton>
              </form>
            ) : (
              <KV entries={[["Technician", p.technician?.name ?? "Unassigned"], ["Sales owner", p.sales?.name ?? "Unassigned"]]} />
            )}
          </div>

          <div className="card">
            <h2>Activity history</h2>
            {!p.deletedAt && (
              <form action={addProjectNoteAction} className="row" style={{ marginBottom: 8 }}>
                {hidden}
                <input name="content" placeholder="Add a note" style={{ flex: 1 }} />
                <SubmitButton className="secondary small">Add</SubmitButton>
              </form>
            )}
            <ul className="timeline">
              {acts.map((a) => (
                <li key={a.id} className="small">
                  <span className="muted">{fmtDate(a.createdAt)}</span> <span className="badge mute">{a.type.toLowerCase().replace("_", " ")}</span> {a.content}
                  <span className="muted"> – {a.actorLabel || a.actorType.toLowerCase()}</span>
                </li>
              ))}
            </ul>
          </div>

          {canManage && (
            <div className="card">
              <h2>{p.deletedAt ? "Restore project" : "Archive project"}</h2>
              <form action={archiveProjectAction} className="row">
                {hidden}
                {p.deletedAt ? (
                  <SubmitButton className="secondary" name="op" value="restore">Restore project</SubmitButton>
                ) : (
                  <>
                    <input name="reason" placeholder="Reason (required)" style={{ maxWidth: 280 }} />
                    <SubmitButton className="danger small" name="op" value="archive" confirm="Archive this project? History is kept and it can be restored.">Archive</SubmitButton>
                  </>
                )}
              </form>
              <p className="small muted" style={{ marginTop: 6 }}>Authorized or in-progress projects can&apos;t be archived.</p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
