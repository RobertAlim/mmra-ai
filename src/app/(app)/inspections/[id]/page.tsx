import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { runAnalysisAction } from "@/app/actions/technical";
import { addInspectionNoteAction, archiveInspectionAction, assignInspectionAction, returnInspectionAction } from "@/app/actions/inspections";
import { InspectionEditor } from "@/components/inspections/InspectionEditor";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { projects, users } from "@/db/schema";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { INSPECTION_CATEGORIES, INSPECTION_STATUS, RETURNABLE_STATUSES, type InspectionStatus } from "@/lib/inspections/model";
import { getInspectionFor, inspectionNotesFor, InspectionError, listAttachments, loadDocument, submissionsFor } from "@/lib/inspections/service";
import { getSetting } from "@/lib/settings";
import { REPORT_STATUS, reportsForInspection } from "@/lib/technical/service";
import { usersWithRole } from "@/lib/users";
import { fmtDate } from "@/lib/util";

export const maxDuration = 300; // "Run analysis now" executes the Technical Agent in this request

export default async function InspectionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const found = await getInspectionFor(user, id).catch((e) => {
    if (e instanceof InspectionError) return null;
    throw e;
  });
  if (!found) notFound();
  const { insp, access } = found;
  const [project, tech, doc, attachments, notes, submissions, settings, techs] = await Promise.all([
    db.query.projects.findFirst({ where: eq(projects.id, insp.projectId), with: { client: true } }),
    insp.assignedTechnicianId ? db.query.users.findFirst({ where: eq(users.id, insp.assignedTechnicianId) }) : Promise.resolve(null),
    loadDocument(id),
    listAttachments(id),
    inspectionNotesFor(id),
    submissionsFor(id),
    getSetting("inspection"),
    access.canManage ? usersWithRole("TECHNICIAN") : Promise.resolve([]),
  ]);
  const seeTechnical = hasPermission(user, "technical.view");
  const reports = seeTechnical ? await reportsForInspection(id) : [];
  const canRunAnalysis = hasPermission(user, "technical.validate") && ["SUBMITTED", "AI_ANALYSIS", "FOR_TECHNICAL_VALIDATION"].includes(insp.status) && !insp.deletedAt;
  const status = INSPECTION_STATUS[insp.status];
  const canSeeProject = hasPermission(user, "projects.view") || project?.assignedTechnicianId === user.id;
  const category = INSPECTION_CATEGORIES.find((c) => c.key === insp.category)?.label ?? insp.category;

  return (
    <>
      <PageHeader
        title={`${insp.code} – ${project?.name ?? "Project"}`}
        sub={[project?.client?.name, project?.location, `${insp.inspectionType === "REMOTE" ? "Remote" : "Physical"} inspection`, category, tech ? `Technician: ${tech.name}` : "No technician assigned"].filter(Boolean).join(" · ")}
      >
        {insp.deletedAt && <span className="badge mute">Archived</span>}
        <span className={`badge ${status?.tone ?? ""}`}>{status?.label ?? insp.status}</span>
        {project && canSeeProject && <Link className="btn secondary" href={`/projects/${project.id}`}>Project {project.code}</Link>}
        <Link className="btn secondary" href={`/inspections/${id}/report`} target="_blank">Report</Link>
      </PageHeader>
      <Flash sp={sp} />

      {insp.status === "RETURNED_FOR_REVISION" && insp.returnInstructions && (
        <div className="notice"><b>Returned for revision {insp.returnedAt ? `(${fmtDate(insp.returnedAt)})` : ""}:</b> {insp.returnInstructions}</div>
      )}
      {insp.status === "VALIDATED" && <div className="flash ok">Technically validated – this inspection is final.</div>}
      {["SUBMITTED", "AI_ANALYSIS", "FOR_TECHNICAL_VALIDATION"].includes(insp.status) && (
        <div className="flash ok">Submitted {insp.submittedAt ? fmtDate(insp.submittedAt) : ""} – locked while the technical team reviews it.</div>
      )}

      {seeTechnical && (reports.length > 0 || canRunAnalysis) && (
        <div className="card no-print">
          <div className="row between">
            <h2 style={{ margin: 0 }}>Technical analysis</h2>
            {canRunAnalysis && (
              <form action={runAnalysisAction}>
                <input type="hidden" name="inspectionId" value={id} />
                <input type="hidden" name="back" value={`/inspections/${id}`} />
                <SubmitButton className="small" confirm={reports.some((r) => r.status === "FOR_VALIDATION") ? "Replace the current draft report with a new analysis?" : undefined}>
                  {reports.some((r) => r.status === "FOR_VALIDATION") ? "Re-run analysis" : "Run analysis now"}
                </SubmitButton>
              </form>
            )}
          </div>
          {reports.length === 0 ? (
            <p className="small muted" style={{ marginTop: 8 }}>Queued for the Technical Agent – the scheduler processes it within a few minutes.</p>
          ) : (
            <table className="mt-2">
              <thead><tr><th>Report</th><th>Version</th><th>AI</th><th>Status</th><th>Created</th></tr></thead>
              <tbody>
                {reports.map((r) => (
                  <tr key={r.id}>
                    <td><Link href={`/technical/${r.id}`}><b>{r.code}</b></Link></td>
                    <td className="small">inspection v{r.inspectionVersion} · rev {r.revision}</td>
                    <td className="small">{r.aiStatus.toLowerCase()}</td>
                    <td><span className={`badge ${REPORT_STATUS[r.status]?.tone ?? ""}`}>{REPORT_STATUS[r.status]?.label ?? r.status}</span></td>
                    <td className="small muted">{fmtDate(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      <InspectionEditor
        key={`${id}:${insp.status}`}
        inspection={{ id, code: insp.code, status: insp.status, version: insp.version, canEdit: access.canEdit, canAddFiles: access.canEdit }}
        userId={user.id}
        initialDocument={doc}
        initialAttachments={attachments.filter((a) => a.status === "UPLOADED")}
        settings={settings}
        initialTab={sp.tab}
      />

      <div className="grid g2 mt-4">
        <div className="card">
          <h2>Notes & history</h2>
          {(access.canEditContent || access.canValidate) && (
            <form action={addInspectionNoteAction} className="row" style={{ marginBottom: 10 }}>
              <input type="hidden" name="inspectionId" value={id} />
              <input name="content" placeholder="Add a note for the team" style={{ flex: 1, minWidth: 200 }} required />
              <SubmitButton className="small">Add</SubmitButton>
            </form>
          )}
          <ul className="timeline" style={{ maxHeight: 360, overflowY: "auto" }}>
            {notes.map((n) => (
              <li key={n.id}>
                <div className="small muted">{fmtDate(n.createdAt)} · {n.authorLabel} · {n.type.toLowerCase()}</div>
                <div>{n.content}</div>
              </li>
            ))}
          </ul>
          {submissions.length > 0 && <p className="small muted" style={{ marginTop: 8 }}>Submitted versions kept: {submissions.map((s) => `v${s.version} (${fmtDate(s.createdAt, false)})`).join(", ")}</p>}
        </div>

        <div className="space-y-4">
          {access.canValidate && RETURNABLE_STATUSES.includes(insp.status as InspectionStatus) && (
            <form action={returnInspectionAction} className="card">
              <h2>Technical review</h2>
              <input type="hidden" name="inspectionId" value={id} />
              <Field label="Return for revision – what must the technician fix?">
                <textarea name="instructions" required minLength={5} rows={3} />
              </Field>
              <SubmitButton className="secondary">Return for revision</SubmitButton>
              <p className="small muted" style={{ marginTop: 8 }}>Validation happens on the technical report and always needs a human reviewer.</p>
            </form>
          )}
          {access.canManage && (
            <form action={assignInspectionAction} className="card">
              <h2>Assignment</h2>
              <input type="hidden" name="inspectionId" value={id} />
              <Field label="Technician">
                <select name="technicianId" defaultValue={insp.assignedTechnicianId ?? ""}>
                  <option value="">Unassigned</option>
                  {techs.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </Field>
              <SubmitButton className="secondary">Save assignment</SubmitButton>
            </form>
          )}
          {hasPermission(user, "inspections.manage") && (
            <form action={archiveInspectionAction} className="card">
              <h2>{insp.deletedAt ? "Restore" : "Archive"}</h2>
              <input type="hidden" name="inspectionId" value={id} />
              {insp.deletedAt ? (
                <input type="hidden" name="restore" value="1" />
              ) : (
                <Field label="Reason"><input name="reason" required /></Field>
              )}
              <SubmitButton className="secondary" confirm={insp.deletedAt ? undefined : "Archive this inspection? It stays in the system and can be restored."}>
                {insp.deletedAt ? "Restore inspection" : "Archive inspection"}
              </SubmitButton>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
