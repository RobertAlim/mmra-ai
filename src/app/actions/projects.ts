"use server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { clientContacts, leads, projects } from "@/db/schema";
import { hasPermission, requirePermission } from "@/lib/auth";
import { archiveProject, assignProject, changeProjectStatus, createProject, logProjectActivity, restoreProject, type ProjectStatus } from "@/lib/projects";
import { intakeRequirements, saveProjectRequirements } from "@/lib/project-requirements";
import { RequirementsSchema } from "@/lib/sales/requirements";
import { num, run, str } from "./helpers";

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
    await assignProject(id, { technicianId: str(fd, "assignedTechnicianId") || null, salesId: str(fd, "assignedSalesId") || null }, { type: "USER", id: user.id, label: user.email });
    return "Assignments saved – assignees notified";
  });
}

export async function updateProjectAction(fd: FormData) {
  const user = await requirePermission("projects.manage");
  const id = str(fd, "projectId");
  await run(`/projects/${id}`, async () => {
    if (!str(fd, "name")) throw new Error("Project name is required");
    const priority = ["LOW", "NORMAL", "HIGH", "URGENT"].includes(str(fd, "priority")) ? str(fd, "priority") : "NORMAL";
    const clientId = str(fd, "clientId") || null;
    const siteContactId = str(fd, "siteContactId") || null;
    if (siteContactId) {
      const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.id, siteContactId) });
      if (!c || c.clientId !== clientId) throw new Error("The site contact must belong to the selected client");
    }
    await db
      .update(projects)
      .set({ name: str(fd, "name"), location: str(fd, "location"), establishmentType: str(fd, "establishmentType"), description: str(fd, "description"), priority, clientId, siteContactId })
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

export async function archiveProjectAction(fd: FormData) {
  const user = await requirePermission("projects.manage");
  const id = str(fd, "projectId");
  await run(`/projects/${id}`, async () => {
    if (str(fd, "op") === "restore") {
      await restoreProject(id, { type: "USER", id: user.id, label: user.email });
      return "Project restored";
    }
    await archiveProject(id, { type: "USER", id: user.id, label: user.email }, str(fd, "reason"));
    return "Project archived";
  });
}

export async function saveRequirementsAction(fd: FormData) {
  const user = await requirePermission("projects.manage", "leads.manage");
  const id = str(fd, "projectId");
  await run(`/projects/${id}`, async () => {
    const tri = (k: string) => (str(fd, k) === "yes" ? true : str(fd, k) === "no" ? false : null);
    const areas = str(fd, "areas")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [name, cams, env, ...notes] = l.split("|").map((x) => x.trim());
        return { name, cameras: cams ? Number(cams) || null : null, environment: (["indoor", "outdoor", "mixed"].includes(env) ? env : "unknown") as "indoor" | "outdoor" | "mixed" | "unknown", notes: notes.join(" | ") };
      });
    const coverage = ["indoor", "outdoor", "both"].includes(str(fd, "coverage")) ? (str(fd, "coverage") as "indoor" | "outdoor" | "both") : "";
    const req = RequirementsSchema.parse({
      propertyType: str(fd, "propertyType"),
      siteAddress: str(fd, "siteAddress"),
      areas,
      approxCameraCount: num(fd, "approxCameraCount"),
      coverage,
      recordingDays: num(fd, "recordingDays"),
      resolution: str(fd, "resolution"),
      remoteViewing: tri("remoteViewing"),
      nightVision: tri("nightVision"),
      audio: tri("audio"),
      backupPower: tri("backupPower"),
      backupHours: num(fd, "backupHours"),
      expandable: tri("expandable"),
      existingCabling: str(fd, "existingCabling"),
      approxCableMeters: num(fd, "approxCableMeters"),
      budgetRange: str(fd, "budgetRange"),
      timeline: str(fd, "timeline"),
      notes: str(fd, "notes"),
    });
    await saveProjectRequirements(id, req, { type: "USER", id: user.id, label: user.email });
    return "Requirements saved";
  });
}

export async function intakeRequirementsAction(fd: FormData) {
  const user = await requirePermission("projects.manage", "leads.manage");
  const id = str(fd, "projectId");
  await run(`/projects/${id}`, async () => {
    const r = await intakeRequirements(id, str(fd, "clientText"), { type: "USER", id: user.id, label: user.email });
    return r.missing.length ? `Requirements structured. Still missing: ${r.missing.join(", ")}` : "Requirements structured – all core items captured";
  });
}
