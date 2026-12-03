/**
 * Project records and the 12-step workflow state.
 * A project is created at Step 2 (from a lead or directly) and moves through the workflow.
 * IN_PROGRESS (execution) is only reachable through AUTHORIZE PROJECT (lib/sales/deals.ts).
 */
import { and, count, desc, eq, like } from "drizzle-orm";
import { db } from "@/db";
import { clients, leads, projectActivities, projects } from "@/db/schema";
import { audit } from "./security";

export const PROJECT_STATUSES = [
  { key: "PLANNING", label: "Planning", progress: 10, color: "#16a34a" },
  { key: "SITE_INSPECTION", label: "Site Inspection", progress: 25, color: "#84cc16" },
  { key: "TECHNICAL_DESIGN", label: "Technical Design", progress: 45, color: "#65a30d" },
  { key: "QUOTATION", label: "Quotation", progress: 60, color: "#bef264" },
  { key: "PROPOSAL", label: "Proposal", progress: 75, color: "#a3a3a3" },
  { key: "AWAITING_AUTHORIZATION", label: "Awaiting Authorization", progress: 85, color: "#facc15" },
  { key: "IN_PROGRESS", label: "In Progress", progress: 90, color: "#0ea5e9" },
  { key: "ON_HOLD", label: "On Hold", progress: 0, color: "#f97316" },
  { key: "COMPLETED", label: "Completed / Won", progress: 100, color: "#15803d" },
  { key: "CANCELLED", label: "Cancelled", progress: 0, color: "#9ca3af" },
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]["key"];
export const PROJECT_STATUS: Record<string, (typeof PROJECT_STATUSES)[number]> = Object.fromEntries(PROJECT_STATUSES.map((s) => [s.key, s]));

/** Statuses that a user may choose manually. The rest are set by approvals. */
export const MANUAL_PROJECT_STATUSES: ProjectStatus[] = ["PLANNING", "SITE_INSPECTION", "TECHNICAL_DESIGN", "QUOTATION", "PROPOSAL", "ON_HOLD", "CANCELLED"];
export const OPEN_PROJECT_STATUSES: ProjectStatus[] = ["PLANNING", "SITE_INSPECTION", "TECHNICAL_DESIGN", "QUOTATION", "PROPOSAL", "AWAITING_AUTHORIZATION", "IN_PROGRESS", "ON_HOLD"];

export const ESTABLISHMENT_TYPES = ["School", "Office", "Warehouse", "Retail store", "Residential", "Factory", "Hospital / clinic", "Hotel / resort", "Government", "Condominium", "Other"];

export type Actor = { type: "USER" | "AGENT" | "SYSTEM"; id?: string | null; label: string };

export async function logProjectActivity(projectId: string, type: string, content: string, actor: Actor) {
  await db.insert(projectActivities).values({ projectId, type, content, actorType: actor.type, actorId: actor.id ?? null, actorLabel: actor.label });
}

async function nextCode() {
  const year = new Date().getFullYear();
  const [{ n }] = await db.select({ n: count() }).from(projects).where(like(projects.code, `PRJ-${year}-%`));
  return `PRJ-${year}-${String(n + 1).padStart(4, "0")}`;
}

export interface NewProjectInput {
  name: string;
  clientId?: string | null;
  clientName?: string;
  leadId?: string | null;
  establishmentType?: string;
  location?: string;
  description?: string;
  requirements?: unknown;
  assignedTechnicianId?: string | null;
  assignedSalesId?: string | null;
}

export async function createProject(input: NewProjectInput, actor: Actor) {
  if (!input.name.trim()) throw new Error("Project name is required");
  if (input.leadId) {
    const existing = await db.query.projects.findFirst({ where: eq(projects.leadId, input.leadId) });
    if (existing) throw new Error(`Lead already has project ${existing.code}`);
  }
  let clientId = input.clientId ?? null;
  if (!clientId && input.leadId) {
    const lead = await db.query.leads.findFirst({ where: eq(leads.id, input.leadId) });
    clientId = lead?.clientId ?? null;
  }
  if (!clientId && input.clientName?.trim()) {
    const [c] = await db.insert(clients).values({ name: input.clientName.trim(), establishmentType: input.establishmentType ?? "" }).returning();
    clientId = c.id;
  }
  // Retry on the (rare) race for the same sequential code.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const [p] = await db
        .insert(projects)
        .values({
          code: await nextCode(),
          name: input.name.trim(),
          clientId,
          leadId: input.leadId ?? null,
          establishmentType: input.establishmentType ?? "",
          location: input.location ?? "",
          description: input.description ?? "",
          requirements: JSON.stringify(input.requirements ?? {}),
          assignedTechnicianId: input.assignedTechnicianId ?? null,
          assignedSalesId: input.assignedSalesId ?? null,
          createdBy: actor.label,
        })
        .returning();
      await logProjectActivity(p.id, "SYSTEM", `Project ${p.code} created${input.leadId ? " from lead" : ""}.`, actor);
      await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "project.create", entityType: "project", entityId: p.id, projectId: p.id });
      return p;
    } catch (e) {
      if (attempt === 2 || !String(e).includes("unique")) throw e;
    }
  }
  throw new Error("Could not allocate a project code");
}

export async function changeProjectStatus(projectId: string, status: ProjectStatus, actor: Actor & { system?: boolean }, note?: string) {
  const p = await db.query.projects.findFirst({ where: eq(projects.id, projectId) });
  if (!p) throw new Error("Project not found");
  if (p.status === status) return p;
  if (!actor.system) {
    if (!MANUAL_PROJECT_STATUSES.includes(status)) throw new Error(`"${PROJECT_STATUS[status].label}" is set by the approval workflow.`);
    if (["IN_PROGRESS", "COMPLETED"].includes(p.status) && status !== "ON_HOLD") throw new Error("An authorized project cannot be moved back into pre-sales stages.");
  }
  const [updated] = await db
    .update(projects)
    .set({ status, statusChangedAt: new Date(), ...(status === "COMPLETED" ? { completedAt: new Date() } : {}) })
    .where(eq(projects.id, projectId))
    .returning();
  await logProjectActivity(projectId, "STATUS_CHANGE", `${PROJECT_STATUS[p.status]?.label ?? p.status} → ${PROJECT_STATUS[status].label}${note ? ` — ${note}` : ""}`, actor);
  await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "project.status", entityType: "project", entityId: projectId, projectId, detail: { from: p.status, to: status, note } });
  return updated;
}

export async function projectForLead(leadId: string) {
  return db.query.projects.findFirst({ where: eq(projects.leadId, leadId) });
}

export async function recentProjects(limit = 8, onlyTechnicianId?: string) {
  return db.query.projects.findMany({
    where: onlyTechnicianId ? and(eq(projects.assignedTechnicianId, onlyTechnicianId)) : undefined,
    orderBy: desc(projects.updatedAt),
    limit,
    with: { client: true },
  });
}
