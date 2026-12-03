"use server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { leads, projects } from "@/db/schema";
import { hasPermission, requirePermission } from "@/lib/auth";
import { changeProjectStatus, createProject, logProjectActivity, type ProjectStatus } from "@/lib/projects";
import { audit } from "@/lib/security";
import { run, str } from "./helpers";

export async function createProjectAction(fd: FormData) {
  const user = await requirePermission("projects.manage");
  let id = "";
  await run(
    "/projects/new",
    async () => {
      const leadId = str(fd, "leadId") || null;
      if (leadId && !(await db.query.leads.findFirst({ where: eq(leads.id, leadId) }))) throw new Error("Lead not found");
      const p = await createProject(
        {
          name: str(fd, "name"),
          clientId: str(fd, "clientId") || null,
          clientName: str(fd, "clientName"),
          leadId,
          establishmentType: str(fd, "establishmentType"),
          location: str(fd, "location"),
          description: str(fd, "description"),
          assignedTechnicianId: str(fd, "assignedTechnicianId") || null,
          assignedSalesId: str(fd, "assignedSalesId") || null,
        },
        { type: "USER", id: user.id, label: user.email },
      );
      id = p.id;
    },
    () => `/projects/${id}?ok=Project%20created`,
  );
}

export async function changeProjectStatusAction(fd: FormData) {
  const user = await requirePermission("projects.manage");
  const id = str(fd, "projectId");
  await run(`/projects/${id}`, async () => {
    await changeProjectStatus(id, str(fd, "status") as ProjectStatus, { type: "USER", id: user.id, label: user.email }, str(fd, "note") || undefined);
    return "Status updated";
  });
}

export async function assignProjectAction(fd: FormData) {
  const user = await requirePermission("projects.assign");
  const id = str(fd, "projectId");
  await run(`/projects/${id}`, async () => {
    const tech = str(fd, "assignedTechnicianId") || null;
    const sales = str(fd, "assignedSalesId") || null;
    await db.update(projects).set({ assignedTechnicianId: tech, assignedSalesId: sales }).where(eq(projects.id, id));
    await logProjectActivity(id, "ASSIGNMENT", "Assignments updated", { type: "USER", id: user.id, label: user.email });
    await audit({ actorType: "USER", actorId: user.id, actorLabel: user.email, action: "project.assign", entityType: "project", entityId: id, projectId: id, detail: { tech, sales } });
    return "Assignments saved";
  });
}

export async function updateProjectAction(fd: FormData) {
  const user = await requirePermission("projects.manage");
  const id = str(fd, "projectId");
  await run(`/projects/${id}`, async () => {
    await db
      .update(projects)
      .set({ name: str(fd, "name"), location: str(fd, "location"), establishmentType: str(fd, "establishmentType"), description: str(fd, "description") })
      .where(eq(projects.id, id));
    await logProjectActivity(id, "NOTE", "Project details updated", { type: "USER", id: user.id, label: user.email });
    return "Project updated";
  });
}

export async function addProjectNoteAction(fd: FormData) {
  const user = await requirePermission("projects.view", "projects.view_assigned");
  const id = str(fd, "projectId");
  await run(`/projects/${id}`, async () => {
    if (!str(fd, "content")) throw new Error("Write a note");
    const p = await db.query.projects.findFirst({ where: eq(projects.id, id) });
    if (!p) throw new Error("Project not found");
    if (!hasPermission(user, "projects.view") && p.assignedTechnicianId !== user.id) throw new Error("Not your project");
    await logProjectActivity(id, "NOTE", str(fd, "content"), { type: "USER", id: user.id, label: user.email });
    return "Note added";
  });
}
