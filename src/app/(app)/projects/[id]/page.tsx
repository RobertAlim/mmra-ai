import { asc, desc, eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addProjectNoteAction, assignProjectAction, changeProjectStatusAction, updateProjectAction } from "@/app/actions/projects";
import { updateTaskAction } from "@/app/actions/workforce";
import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Empty, Field, Flash, KV, PageHeader, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { projectActivities, projects, proposals, tasks } from "@/db/schema";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { ESTABLISHMENT_TYPES, MANUAL_PROJECT_STATUSES, PROJECT_STATUS, PROJECT_STATUSES } from "@/lib/projects";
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

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const p = await db.query.projects.findFirst({ where: eq(projects.id, id), with: { client: true, lead: true, technician: true, handoff: true } });
  if (!p || p.deletedAt) notFound();
  if (!hasPermission(user, "projects.view") && p.assignedTechnicianId !== user.id) notFound();

  const canManage = hasPermission(user, "projects.manage");
  const canAssign = hasPermission(user, "projects.assign");
  const seeMoney = hasPermission(user, "quotations.view");
  const [acts, taskList, quotes, techs, sales] = await Promise.all([
    db.query.projectActivities.findMany({ where: eq(projectActivities.projectId, id), orderBy: desc(projectActivities.createdAt), limit: 100 }),
    db.query.tasks.findMany({ where: eq(tasks.projectId, id), orderBy: asc(tasks.dueAt) }),
    seeMoney && p.leadId ? db.query.proposals.findMany({ where: eq(proposals.leadId, p.leadId), orderBy: desc(proposals.createdAt) }) : Promise.resolve([]),
    canAssign ? usersWithRole("TECHNICIAN") : Promise.resolve([]),
    canAssign ? usersWithRole("SALES") : Promise.resolve([]),
  ]);
  const status = PROJECT_STATUS[p.status];
  const step = STEP_BY_STATUS[p.status] ?? 1;
  const hidden = <input type="hidden" name="projectId" value={p.id} />;

  return (
    <>
      <PageHeader title={`${p.code} – ${p.name}`} sub={`${p.client?.name ?? "No client"}${p.location ? ` · ${p.location}` : ""}${p.establishmentType ? ` · ${p.establishmentType}` : ""}`}>
        <Badge variant={p.status === "IN_PROGRESS" ? "blue" : "default"}>{status?.label ?? p.status}</Badge>
        {p.lead && hasPermission(user, "leads.view") && <Link className="btn secondary" href={`/sales/leads/${p.lead.id}`}>Lead</Link>}
        {p.handoff && hasPermission(user, "approvals.view") && <Link className="btn secondary" href={`/sales/handoffs/${p.handoff.id}`}>Handoff</Link>}
      </PageHeader>
      <Flash sp={sp} />

      <div className="card">
        <div className="row between" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>Workflow</h2>
          <span className="small muted">Step {step} of 12</span>
        </div>
        <Progress value={(step / 12) * 100} />
        <ol className="mt-3 grid grid-cols-2 gap-1 text-xs md:grid-cols-4 xl:grid-cols-6">
          {WORKFLOW.map((w, i) => (
            <li key={w} className={i + 1 <= step ? "font-semibold text-lime-800" : "text-neutral-400"}>
              {i + 1}. {w}
            </li>
          ))}
        </ol>
        {p.executionAuthorizedAt && <p className="small" style={{ marginTop: 8 }}>Execution authorized by {p.executionAuthorizedBy} on {fmtDate(p.executionAuthorizedAt)}.</p>}
      </div>

      <div className="grid g2">
        <div>
          <div className="card">
            <h2>Project details</h2>
            {canManage ? (
              <form action={updateProjectAction}>
                {hidden}
                <div className="grid g2">
                  <Field label="Name"><input name="name" defaultValue={p.name} /></Field>
                  <Field label="Location"><input name="location" defaultValue={p.location} /></Field>
                  <Field label="Establishment type">
                    <select name="establishmentType" defaultValue={p.establishmentType}>
                      <option value="">—</option>
                      {ESTABLISHMENT_TYPES.map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </Field>
                </div>
                <Field label="Description"><textarea name="description" rows={4} defaultValue={p.description} /></Field>
                <SubmitButton className="secondary small">Save details</SubmitButton>
              </form>
            ) : (
              <KV entries={[["Location", p.location || "—"], ["Establishment", p.establishmentType || "—"], ["Description", <pre key="d">{p.description || "—"}</pre>]]} />
            )}
          </div>

          {seeMoney && (
            <div className="card">
              <h2>Quotations</h2>
              {quotes.length === 0 ? (
                <Empty>No quotations yet.</Empty>
              ) : (
                <table>
                  <tbody>
                    {quotes.map((q) => (
                      <tr key={q.id}>
                        <td><Link href={`/sales/proposals/${q.id}`}>{q.number}</Link> v{q.version}</td>
                        <td><StatusBadge status={q.status} /></td>
                        <td className="num">{money(q.total)}</td>
                      </tr>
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
          {canManage && (
            <div className="card">
              <h2>Status</h2>
              {MANUAL_PROJECT_STATUSES.includes(p.status as never) || p.status === "ON_HOLD" ? (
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
                <SubmitButton className="secondary small">Save assignments</SubmitButton>
              </form>
            ) : (
              <p>Technician: {p.technician?.name ?? "Unassigned"}</p>
            )}
          </div>

          <div className="card">
            <h2>Activity history</h2>
            <form action={addProjectNoteAction} className="row" style={{ marginBottom: 8 }}>
              {hidden}
              <input name="content" placeholder="Add a note" style={{ flex: 1 }} />
              <SubmitButton className="secondary small">Add</SubmitButton>
            </form>
            <ul className="timeline">
              {acts.map((a) => (
                <li key={a.id} className="small">
                  <span className="muted">{fmtDate(a.createdAt)}</span> <span className="badge mute">{a.type.toLowerCase().replace("_", " ")}</span> {a.content}
                  <span className="muted"> – {a.actorLabel || a.actorType.toLowerCase()}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </>
  );
}
