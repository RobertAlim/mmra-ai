import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import Link from "next/link";
import { createInspectionAction } from "@/app/actions/inspections";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { INSPECTION_CATEGORIES } from "@/lib/inspections/model";
import { usersWithRole } from "@/lib/users";

const OPEN = ["PLANNING", "SITE_INSPECTION", "TECHNICAL_DESIGN", "QUOTATION", "PROPOSAL", "ON_HOLD"];

export default async function NewInspectionPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const manage = hasPermission(user, "inspections.manage");
  const [projectList, techs] = await Promise.all([
    db.query.projects.findMany({
      where: and(isNull(projects.deletedAt), inArray(projects.status, OPEN), manage ? undefined : eq(projects.assignedTechnicianId, user.id)),
      orderBy: desc(projects.updatedAt),
      limit: 500,
      with: { client: true },
    }),
    manage ? usersWithRole("TECHNICIAN") : Promise.resolve([]),
  ]);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const preset = projectList.find((p) => p.id === sp.project);

  return (
    <>
      <PageHeader title="New site inspection" sub="Physical (on site) or remote (photos / video call) inspection for a project" />
      <Flash sp={sp} />
      {projectList.length === 0 ? (
        <div className="card">
          <p>{manage ? "There are no open projects. Create a project first." : "No open projects are assigned to you. Ask your supervisor to assign you to a project."}</p>
          {hasPermission(user, "projects.manage") && <Link className="btn" href="/projects/new">New project</Link>}
        </div>
      ) : (
        <form action={createInspectionAction} className="card" style={{ maxWidth: 720 }}>
          <Field label="Project *">
            <select name="projectId" required defaultValue={preset?.id ?? ""}>
              <option value="" disabled>Select a project…</option>
              {projectList.map((p) => (
                <option key={p.id} value={p.id}>{p.code} – {p.name}{p.client ? ` (${p.client.name})` : ""}</option>
              ))}
            </select>
          </Field>
          <div className="grid g3" style={{ gap: 12 }}>
            <Field label="Inspection type">
              <select name="inspectionType" defaultValue="PHYSICAL">
                <option value="PHYSICAL">Physical (on site)</option>
                <option value="REMOTE">Remote</option>
              </select>
            </Field>
            <Field label="Inspection date"><input type="date" name="inspectionDate" defaultValue={today} /></Field>
            <Field label="Category">
              <select name="category" defaultValue="NEW_INSTALLATION">
                {INSPECTION_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
            </Field>
          </div>
          {manage && (
            <Field label="Technician" hint="Defaults to the technician assigned to the project">
              <select name="assignedTechnicianId" defaultValue="">
                <option value="">Project technician</option>
                {techs.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Field>
          )}
          <p className="small muted">Starting an inspection moves a project in Planning to the Site Inspection stage.</p>
          <SubmitButton>Start inspection</SubmitButton>
        </form>
      )}
    </>
  );
}
