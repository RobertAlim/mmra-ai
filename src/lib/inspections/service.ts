/**
 * Site inspection services (server only).
 *
 * Access
 *   inspections.view            – read every inspection
 *   inspections.manage          – create / edit / assign any inspection
 *   inspections.edit_assigned   – read & edit only inspections assigned to me (technicians)
 *   inspections.validate        – return a submitted inspection for revision (validation itself is Phase 4)
 *
 * Saving uses optimistic concurrency: the browser sends the version it started from. If somebody else saved
 * in between, nothing is overwritten – the caller gets a conflict with the server copy and decides.
 */
import { and, asc, count, desc, eq, getTableColumns, ilike, inArray, isNull, like, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { db } from "@/db";
import {
  cableMeasurements,
  cameraLocations,
  inspectionAreas,
  inspectionAttachments,
  inspectionDrawings,
  inspectionEquipment,
  inspectionNotes,
  inspectionSubmissions,
  powerAssessments,
  projects,
  siteInspections,
  technicalReports,
} from "@/db/schema";
import { AGENT_KEYS } from "@/lib/agents/registry";
import { enqueueTask, TASK_TYPES } from "@/lib/agents/tasks";
import type { SessionUser } from "@/lib/auth";
import { notify } from "@/lib/log";
import { changeProjectStatus, logProjectActivity } from "@/lib/projects";
import { audit } from "@/lib/security";
import { getSetting } from "@/lib/settings";
import { buildObjectKey, objectInfo, presignedDownloadUrl, presignedUploadUrl, r2Configured, validateFile, type FileKind } from "@/lib/storage/r2";
import { parseJson } from "@/lib/util";
import { checkCompleteness } from "./calc";
import {
  EDITABLE_STATUSES,
  INSPECTION_STATUS,
  InspectionDocumentSchema,
  RETURNABLE_STATUSES,
  StorageProfileSchema,
  type AttachmentInfo,
  type InspectionDocument,
  type InspectionStatus,
} from "./model";

export type InspectionUser = Pick<SessionUser, "id" | "name" | "permissions">;
type InspectionRow = typeof siteInspections.$inferSelect;

const has = (u: InspectionUser, p: string) => u.permissions.includes(p as never);

export class InspectionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// ───────────────────────── Access ─────────────────────────

export function inspectionAccess(user: InspectionUser, insp: Pick<InspectionRow, "assignedTechnicianId" | "status" | "deletedAt">) {
  const assigned = !!insp.assignedTechnicianId && insp.assignedTechnicianId === user.id;
  const manage = has(user, "inspections.manage");
  const canView = has(user, "inspections.view") || manage || (has(user, "inspections.edit_assigned") && assigned);
  const editableStatus = EDITABLE_STATUSES.includes(insp.status as InspectionStatus) && !insp.deletedAt;
  const canEditContent = manage || (has(user, "inspections.edit_assigned") && assigned);
  return {
    canView,
    canEdit: canView && canEditContent && editableStatus,
    canEditContent,
    canValidate: has(user, "inspections.validate") && !insp.deletedAt,
    canManage: manage && !insp.deletedAt,
  };
}

export async function getInspectionFor(user: InspectionUser, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new InspectionError("Inspection not found", 404);
  const insp = await db.query.siteInspections.findFirst({ where: eq(siteInspections.id, id) });
  if (!insp) throw new InspectionError("Inspection not found", 404);
  const access = inspectionAccess(user, insp);
  if (!access.canView || (insp.deletedAt && !has(user, "inspections.manage"))) throw new InspectionError("Inspection not found", 404);
  return { insp, access };
}

export function visibilityFilter(user: InspectionUser): SQL | undefined {
  if (has(user, "inspections.view") || has(user, "inspections.manage")) return undefined;
  if (has(user, "inspections.edit_assigned")) return eq(siteInspections.assignedTechnicianId, user.id);
  return sql`false`;
}

// ───────────────────────── Listing ─────────────────────────

export async function listInspections(user: InspectionUser, f: { status?: string; q?: string; projectId?: string; archived?: boolean } = {}) {
  const where: (SQL | undefined)[] = [visibilityFilter(user)];
  where.push(f.archived ? sql`${siteInspections.deletedAt} is not null` : isNull(siteInspections.deletedAt));
  if (f.status) where.push(eq(siteInspections.status, f.status));
  if (f.projectId) where.push(eq(siteInspections.projectId, f.projectId));
  if (f.q) {
    const q = `%${f.q.replace(/[%_]/g, "")}%`;
    where.push(or(ilike(siteInspections.code, q), ilike(projects.name, q), ilike(projects.code, q), ilike(projects.location, q)));
  }
  return db
    .select({
      id: siteInspections.id,
      code: siteInspections.code,
      status: siteInspections.status,
      inspectionType: siteInspections.inspectionType,
      inspectionDate: siteInspections.inspectionDate,
      updatedAt: siteInspections.updatedAt,
      submittedAt: siteInspections.submittedAt,
      assignedTechnicianId: siteInspections.assignedTechnicianId,
      deletedAt: siteInspections.deletedAt,
      projectId: projects.id,
      projectCode: projects.code,
      projectName: projects.name,
      location: projects.location,
      areas: sql<number>`(select count(*) from inspection_areas a where a.inspection_id = ${siteInspections.id})`.mapWith(Number),
      cables: sql<number>`(select count(*) from cable_measurements c where c.inspection_id = ${siteInspections.id})`.mapWith(Number),
    })
    .from(siteInspections)
    .innerJoin(projects, eq(projects.id, siteInspections.projectId))
    .where(and(...where))
    .orderBy(desc(siteInspections.updatedAt))
    .limit(300);
}

export async function inspectionStatusCounts(user: InspectionUser) {
  const rows = await db
    .select({ status: siteInspections.status, n: count() })
    .from(siteInspections)
    .where(and(visibilityFilter(user), isNull(siteInspections.deletedAt)))
    .groupBy(siteInspections.status);
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)])) as Record<string, number>;
}

// ───────────────────────── Create ─────────────────────────

async function nextCode() {
  const year = new Date().getFullYear();
  const [{ n }] = await db.select({ n: count() }).from(siteInspections).where(like(siteInspections.code, `INS-${year}-%`));
  return `INS-${year}-${String(Number(n) + 1).padStart(4, "0")}`;
}

export interface NewInspectionInput {
  projectId: string;
  inspectionType?: "PHYSICAL" | "REMOTE";
  inspectionDate?: string;
  category?: string;
  assignedTechnicianId?: string | null;
}

export async function createInspection(user: InspectionUser, input: NewInspectionInput) {
  const project = await db.query.projects.findFirst({ where: eq(projects.id, input.projectId) });
  if (!project || project.deletedAt) throw new InspectionError("Project not found", 404);
  const manage = has(user, "inspections.manage");
  const ownProject = has(user, "inspections.edit_assigned") && project.assignedTechnicianId === user.id;
  if (!manage && !ownProject) throw new InspectionError("You can only start inspections for projects assigned to you.", 403);
  if (["IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(project.status)) throw new InspectionError(`Project is ${project.status.toLowerCase().replace("_", " ")} – no new pre-sales inspection.`);
  const technicianId = manage ? (input.assignedTechnicianId ?? project.assignedTechnicianId ?? null) : user.id;
  if (input.inspectionDate && !/^\d{4}-\d{2}-\d{2}$/.test(input.inspectionDate)) throw new InspectionError("Inspection date must be YYYY-MM-DD");
  const settings = await getSetting("inspection");

  let created: InspectionRow | null = null;
  for (let attempt = 0; attempt < 3 && !created; attempt++) {
    try {
      [created] = await db
        .insert(siteInspections)
        .values({
          code: await nextCode(),
          projectId: project.id,
          inspectionType: input.inspectionType ?? "PHYSICAL",
          inspectionDate: input.inspectionDate ?? "",
          category: input.category || "NEW_INSTALLATION",
          assignedTechnicianId: technicianId,
          createdBy: user.name,
        })
        .returning();
    } catch (e) {
      if (attempt === 2 || !String(e).includes("unique")) throw e;
    }
  }
  const insp = created!;
  await db.insert(powerAssessments).values({ inspectionId: insp.id, powerFactor: settings.powerFactor, batteryVoltage: settings.batteryVoltage });
  await addNote(insp.id, "STATUS", `Inspection ${insp.code} created (${insp.inspectionType.toLowerCase()}).`, user);
  await logProjectActivity(project.id, "SYSTEM", `Site inspection ${insp.code} started.`, { type: "USER", id: user.id, label: user.name });
  if (project.status === "PLANNING") {
    await changeProjectStatus(project.id, "SITE_INSPECTION", { type: "SYSTEM", label: "Inspection module", system: true }, `inspection ${insp.code} started`);
  }
  if (technicianId && technicianId !== user.id) {
    await notify("IMPORTANT", `Site inspection assigned: ${insp.code}`, `${project.code} – ${project.name}${project.location ? ` (${project.location})` : ""}`, `/inspections/${insp.id}`, { userId: technicianId });
  }
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "inspection.create", entityType: "inspection", entityId: insp.id, projectId: project.id });
  return insp;
}

// ───────────────────────── Load ─────────────────────────

export async function loadDocument(inspectionId: string): Promise<InspectionDocument> {
  const insp = await db.query.siteInspections.findFirst({ where: eq(siteInspections.id, inspectionId) });
  if (!insp) throw new InspectionError("Inspection not found", 404);
  const [areas, drawings, cables, equipment, power] = await Promise.all([
    db.select().from(inspectionAreas).where(eq(inspectionAreas.inspectionId, inspectionId)).orderBy(asc(inspectionAreas.sortOrder)),
    db.select().from(inspectionDrawings).where(eq(inspectionDrawings.inspectionId, inspectionId)).orderBy(asc(inspectionDrawings.sortOrder)),
    db.select().from(cableMeasurements).where(eq(cableMeasurements.inspectionId, inspectionId)).orderBy(asc(cableMeasurements.sortOrder)),
    db.select().from(inspectionEquipment).where(eq(inspectionEquipment.inspectionId, inspectionId)).orderBy(asc(inspectionEquipment.sortOrder)),
    db.query.powerAssessments.findFirst({ where: eq(powerAssessments.inspectionId, inspectionId) }),
  ]);
  return InspectionDocumentSchema.parse({
    header: {
      inspectionType: insp.inspectionType,
      inspectionDate: insp.inspectionDate,
      category: insp.category,
      notes: insp.notes,
      internetAvailable: insp.internetAvailable,
      internetNotes: insp.internetNotes,
      equipmentLocation: insp.equipmentLocation,
    },
    areas: areas.map(({ inspectionId: _i, sortOrder: _s, ...a }) => a),
    drawings: drawings.map(({ inspectionId: _i, sortOrder: _s, data, ...d }) => ({ ...d, shapes: parseJson(data, []) })),
    cables: cables.map(({ inspectionId: _i, sortOrder: _s, ...c }) => c),
    equipment: equipment.map(({ inspectionId: _i, sortOrder: _s, ...e }) => e),
    storage: parseJson<unknown[]>(insp.storageProfiles, []).map((p) => StorageProfileSchema.parse(p)),
    power: power
      ? {
          items: parseJson(power.items, []),
          backupMinutes: power.backupMinutes,
          upsRequired: power.upsRequired,
          electricalSupply: power.electricalSupply,
          outletAvailability: power.outletAvailability,
          distributionNotes: power.distributionNotes,
          powerFactor: power.powerFactor,
          batteryVoltage: power.batteryVoltage,
        }
      : {},
  });
}

export async function listAttachments(inspectionId: string): Promise<AttachmentInfo[]> {
  const rows = await db.query.inspectionAttachments.findMany({
    where: and(eq(inspectionAttachments.inspectionId, inspectionId), isNull(inspectionAttachments.deletedAt)),
    orderBy: asc(inspectionAttachments.createdAt),
  });
  return rows.map((a) => ({ id: a.id, kind: a.kind, fileName: a.fileName, contentType: a.contentType, size: a.size, caption: a.caption, areaId: a.areaId, status: a.status, createdAt: a.createdAt.toISOString() }));
}

// ───────────────────────── Save ─────────────────────────

/** `SET col = excluded.col` for every column except the listed ones. */
function excludedSet(table: PgTable, skip: string[]) {
  const cols = getTableColumns(table);
  const out: Record<string, SQL> = {};
  for (const [key, col] of Object.entries(cols)) if (!skip.includes(key)) out[key] = sql.raw(`excluded."${col.name}"`);
  return out;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function syncChildren<T extends { id: string }>(
  tx: Tx,
  table: PgTable & { id: never; inspectionId: never },
  inspectionId: string,
  rows: T[],
  toValues: (row: T, i: number) => Record<string, unknown>,
) {
  const t = table as unknown as typeof inspectionAreas; // same id / inspectionId shape for all child tables
  const ids = rows.map((r) => r.id);
  await tx.delete(t).where(ids.length ? and(eq(t.inspectionId, inspectionId), notInArray(t.id, ids)) : eq(t.inspectionId, inspectionId));
  if (!rows.length) return;
  await tx
    .insert(t)
    .values(rows.map((r, i) => ({ ...toValues(r, i), id: r.id, inspectionId })) as never)
    // An id that belongs to another inspection is never touched (setWhere) – the row is simply ignored.
    .onConflictDoUpdate({ target: t.id, set: excludedSet(t, ["id", "inspectionId"]), setWhere: eq(t.inspectionId, inspectionId) });
}

export type SaveResult =
  | { ok: true; version: number; status: string; savedAt: string }
  | { ok: false; conflict: true; serverVersion: number; serverDocument: InspectionDocument; savedBy: string | null; savedAt: string };

export async function saveDocument(user: InspectionUser, inspectionId: string, input: { document: unknown; baseVersion: number; force?: boolean }): Promise<SaveResult> {
  const { insp, access } = await getInspectionFor(user, inspectionId);
  if (!access.canEdit) {
    throw new InspectionError(
      EDITABLE_STATUSES.includes(insp.status as InspectionStatus) ? "You cannot edit this inspection." : `Inspection is ${INSPECTION_STATUS[insp.status]?.label.toLowerCase() ?? insp.status} and locked for editing.`,
      403,
    );
  }
  const parsed = InspectionDocumentSchema.safeParse(input.document);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new InspectionError(`Invalid inspection data at ${i.path.join(".")}: ${i.message}`);
  }
  const doc = parsed.data;
  let areaIds = new Set<string>();
  const fixArea = (id: string | null) => (id && areaIds.has(id) ? id : null);

  if (!input.force && insp.version !== input.baseVersion) return conflictResult(insp);

  const result = await db.transaction(async (tx) => {
    // Version guard inside the transaction: the row lock serializes concurrent saves.
    const [row] = await tx
      .update(siteInspections)
      .set({
        version: sql`${siteInspections.version} + 1`,
        inspectionType: doc.header.inspectionType,
        inspectionDate: doc.header.inspectionDate,
        category: doc.header.category,
        notes: doc.header.notes,
        internetAvailable: doc.header.internetAvailable,
        internetNotes: doc.header.internetNotes,
        equipmentLocation: doc.header.equipmentLocation,
        storageProfiles: JSON.stringify(doc.storage),
        lastSavedById: user.id,
        ...(insp.status === "DRAFT" ? { status: "IN_PROGRESS", statusChangedAt: new Date() } : {}),
      })
      .where(input.force ? eq(siteInspections.id, inspectionId) : and(eq(siteInspections.id, inspectionId), eq(siteInspections.version, input.baseVersion)))
      .returning();
    if (!row) return null;

    await syncChildren(tx, inspectionAreas as never, inspectionId, doc.areas, (a, i) => ({ ...a, sortOrder: i }));
    // Only areas that really belong to this inspection may be referenced.
    areaIds = new Set((await tx.select({ id: inspectionAreas.id }).from(inspectionAreas).where(eq(inspectionAreas.inspectionId, inspectionId))).map((a) => a.id));
    // Drawings / cables / equipment reference areas; unknown area ids are cleared rather than rejected.
    await syncChildren(tx, inspectionDrawings as never, inspectionId, doc.drawings, ({ shapes, ...d }, i) => ({ ...d, areaId: fixArea(d.areaId), data: JSON.stringify(shapes), sortOrder: i }));
    await syncChildren(tx, cableMeasurements as never, inspectionId, doc.cables, (c, i) => ({ ...c, areaId: fixArea(c.areaId), sortOrder: i }));
    await syncChildren(tx, inspectionEquipment as never, inspectionId, doc.equipment, (e, i) => ({ ...e, sortOrder: i }));

    const p = doc.power;
    const powerValues = {
      items: JSON.stringify(p.items),
      backupMinutes: p.backupMinutes,
      upsRequired: p.upsRequired,
      electricalSupply: p.electricalSupply,
      outletAvailability: p.outletAvailability,
      distributionNotes: p.distributionNotes,
      powerFactor: p.powerFactor,
      batteryVoltage: p.batteryVoltage,
    };
    await tx.insert(powerAssessments).values({ inspectionId, ...powerValues }).onConflictDoUpdate({ target: powerAssessments.inspectionId, set: powerValues });

    // Rebuild the camera read model from camera symbols on floor plans that were actually saved.
    await tx.delete(cameraLocations).where(eq(cameraLocations.inspectionId, inspectionId));
    const savedDrawings = await tx.select({ id: inspectionDrawings.id }).from(inspectionDrawings).where(eq(inspectionDrawings.inspectionId, inspectionId));
    const savedIds = new Set(savedDrawings.map((d) => d.id));
    const cams = doc.drawings
      .filter((d) => d.kind === "FLOORPLAN" && savedIds.has(d.id))
      .flatMap((d) =>
        d.shapes
          .filter((s) => s.type === "camera" && s.points.length >= 2)
          .map((s) => ({ inspectionId, drawingId: d.id, shapeId: s.id, areaId: fixArea(d.areaId), label: s.label, cameraType: s.cameraType, x: s.points[0], y: s.points[1], rotation: s.rotation, fov: s.fov, notes: s.text })),
      );
    if (cams.length) await tx.insert(cameraLocations).values(cams);
    return row;
  });
  if (!result) return conflictResult((await db.query.siteInspections.findFirst({ where: eq(siteInspections.id, inspectionId) }))!);

  if (input.force && insp.version !== input.baseVersion) {
    await addNote(inspectionId, "CONFLICT", `Saved over version ${insp.version} (device copy was based on version ${input.baseVersion}).`, user);
    await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "inspection.force_save", entityType: "inspection", entityId: inspectionId, projectId: insp.projectId, detail: { serverVersion: insp.version, baseVersion: input.baseVersion } });
  }
  if (insp.status === "DRAFT") await addNote(inspectionId, "STATUS", "Draft → In progress", user);
  return { ok: true, version: result.version, status: result.status, savedAt: result.updatedAt.toISOString() };
}

async function conflictResult(insp: InspectionRow): Promise<SaveResult> {
  const savedBy = insp.lastSavedById ? (await db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, insp.lastSavedById!) }))?.name ?? null : null;
  return { ok: false, conflict: true, serverVersion: insp.version, serverDocument: await loadDocument(insp.id), savedBy, savedAt: insp.updatedAt.toISOString() };
}

// ───────────────────────── Notes ─────────────────────────

export async function addNote(inspectionId: string, type: string, content: string, user: Pick<InspectionUser, "id" | "name"> | null) {
  await db.insert(inspectionNotes).values({ inspectionId, type, content: content.slice(0, 5000), authorId: user?.id ?? null, authorLabel: user?.name ?? "System" });
}

export async function addUserNote(user: InspectionUser, inspectionId: string, content: string) {
  const { access } = await getInspectionFor(user, inspectionId);
  if (!access.canEditContent && !access.canValidate) throw new InspectionError("You cannot comment on this inspection.", 403);
  if (!content.trim()) throw new InspectionError("Note is empty");
  await addNote(inspectionId, "NOTE", content.trim(), user);
}

// ───────────────────────── Status changes ─────────────────────────

async function setStatus(inspectionId: string, status: InspectionStatus, extra: Partial<typeof siteInspections.$inferInsert> = {}) {
  const [row] = await db.update(siteInspections).set({ status, statusChangedAt: new Date(), ...extra }).where(eq(siteInspections.id, inspectionId)).returning();
  return row;
}

export async function submitInspection(user: InspectionUser, inspectionId: string) {
  const { insp, access } = await getInspectionFor(user, inspectionId);
  if (!access.canEdit) throw new InspectionError("This inspection cannot be submitted in its current state.", 403);
  const doc = await loadDocument(inspectionId);
  const photoCount = (await listAttachments(inspectionId)).filter((a) => a.kind === "image" && a.status === "UPLOADED").length;
  const check = checkCompleteness(doc, { photoCount });
  if (!check.ready) throw new InspectionError(`Cannot submit yet: ${check.blockers.join(" ")}`);
  const pending = await db.select({ n: count() }).from(inspectionAttachments).where(and(eq(inspectionAttachments.inspectionId, inspectionId), eq(inspectionAttachments.status, "PENDING"), isNull(inspectionAttachments.deletedAt)));
  if (Number(pending[0].n) > 0) throw new InspectionError("Some files are still uploading. Wait for uploads to finish (or remove them) before submitting.");

  const row = await setStatus(inspectionId, "SUBMITTED", { submittedAt: new Date(), submittedById: user.id });
  await db.insert(inspectionSubmissions).values({ inspectionId, version: row.version, snapshot: JSON.stringify(doc), submittedById: user.id });
  await addNote(inspectionId, "SUBMIT", `Submitted for technical review (version ${row.version}).${check.warnings.length ? ` Open warnings: ${check.warnings.length}.` : ""}`, user);
  const project = await db.query.projects.findFirst({ where: eq(projects.id, insp.projectId) });
  await logProjectActivity(insp.projectId, "DOCUMENT", `Site inspection ${insp.code} submitted by ${user.name}.`, { type: "USER", id: user.id, label: user.name });
  await notify("IMPORTANT", `Inspection submitted: ${insp.code}`, `${project?.code ?? ""} – ${project?.name ?? ""}. Ready for technical review.`, `/inspections/${inspectionId}`, { roleKey: "TECHNICAL_SUPERVISOR" });
  // Step 5: hand the submitted inspection to the Technical Agent (processed by the scheduler, or "Run analysis now").
  if ((await getSetting("technical")).autoAnalyzeOnSubmit) {
    await enqueueTask({ agentKey: AGENT_KEYS.SOLUTIONS_ENGINEER, type: TASK_TYPES.TECHNICAL_ANALYSIS, payload: { inspectionId }, projectId: insp.projectId, createdBy: "system", dedupeKey: `inspection:${inspectionId}`, priority: 3 });
  }
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "inspection.submit", entityType: "inspection", entityId: inspectionId, projectId: insp.projectId, detail: { version: row.version, warnings: check.warnings } });
  return row;
}

export async function returnForRevision(user: InspectionUser, inspectionId: string, instructions: string) {
  const { insp, access } = await getInspectionFor(user, inspectionId);
  if (!access.canValidate) throw new InspectionError("Only technical reviewers can return an inspection.", 403);
  if (!RETURNABLE_STATUSES.includes(insp.status as InspectionStatus)) throw new InspectionError("Only submitted inspections can be returned for revision.");
  if (instructions.trim().length < 5) throw new InspectionError("Explain what must be revised.");
  const row = await setStatus(inspectionId, "RETURNED_FOR_REVISION", { returnedAt: new Date(), returnInstructions: instructions.trim() });
  // Any technical report drafted from the returned version is retired.
  await db.update(technicalReports).set({ status: "SUPERSEDED" }).where(and(eq(technicalReports.inspectionId, inspectionId), inArray(technicalReports.status, ["GENERATING", "FOR_VALIDATION", "FAILED"])));
  await addNote(inspectionId, "RETURN", instructions.trim(), user);
  await logProjectActivity(insp.projectId, "NOTE", `Site inspection ${insp.code} returned for revision: ${instructions.trim()}`, { type: "USER", id: user.id, label: user.name });
  if (insp.assignedTechnicianId) await notify("IMPORTANT", `Inspection returned: ${insp.code}`, instructions.trim(), `/inspections/${inspectionId}`, { userId: insp.assignedTechnicianId });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "inspection.return", entityType: "inspection", entityId: inspectionId, projectId: insp.projectId, detail: { instructions } });
  return row;
}

export async function assignInspection(user: InspectionUser, inspectionId: string, technicianId: string | null) {
  const { insp, access } = await getInspectionFor(user, inspectionId);
  if (!access.canManage) throw new InspectionError("You cannot assign this inspection.", 403);
  if (technicianId) {
    const { usersWithRole } = await import("@/lib/users");
    if (!(await usersWithRole("TECHNICIAN")).some((t) => t.id === technicianId)) throw new InspectionError("Selected user is not an active technician.");
  }
  await db.update(siteInspections).set({ assignedTechnicianId: technicianId }).where(eq(siteInspections.id, inspectionId));
  await addNote(inspectionId, "STATUS", technicianId ? "Technician assignment changed." : "Technician unassigned.", user);
  if (technicianId && technicianId !== insp.assignedTechnicianId) await notify("IMPORTANT", `Site inspection assigned: ${insp.code}`, "You have been assigned a site inspection.", `/inspections/${inspectionId}`, { userId: technicianId });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "inspection.assign", entityType: "inspection", entityId: inspectionId, projectId: insp.projectId, detail: { technicianId } });
}

export async function archiveInspection(user: InspectionUser, inspectionId: string, reason: string, restore = false) {
  const { insp, access } = await getInspectionFor(user, inspectionId);
  if (!has(user, "inspections.manage")) throw new InspectionError("You cannot archive inspections.", 403);
  void access;
  if (!restore && !reason.trim()) throw new InspectionError("Give a reason for archiving.");
  await db.update(siteInspections).set({ deletedAt: restore ? null : new Date() }).where(eq(siteInspections.id, inspectionId));
  await addNote(inspectionId, "STATUS", restore ? "Restored from archive." : `Archived: ${reason.trim()}`, user);
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: restore ? "inspection.restore" : "inspection.archive", entityType: "inspection", entityId: inspectionId, projectId: insp.projectId, detail: { reason } });
}

// ───────────────────────── Attachments (Cloudflare R2) ─────────────────────────

const KIND_FOLDER: Record<string, string> = { image: "photos", video: "videos", pdf: "documents", audio: "voice-notes" };

export interface UploadRequest {
  kind: FileKind;
  fileName: string;
  contentType: string;
  size: number;
  caption?: string;
  areaId?: string | null;
  clientRef?: string | null;
}

/** Reserves an attachment row and returns a short-lived URL the browser uploads to directly. */
export async function requestUpload(user: InspectionUser, inspectionId: string, req: UploadRequest) {
  const { insp, access } = await getInspectionFor(user, inspectionId);
  if (!access.canEdit) throw new InspectionError("Files can only be added while the inspection is editable.", 403);
  if (!KIND_FOLDER[req.kind]) throw new InspectionError("Unsupported file kind");
  validateFile(req.kind, req.contentType, req.size);
  if (!r2Configured()) throw new InspectionError("File storage (Cloudflare R2) is not configured. Files stay queued on this device until it is.", 503);
  const clientRef = req.clientRef?.slice(0, 64) || null;
  if (clientRef) {
    const existing = await db.query.inspectionAttachments.findFirst({ where: and(eq(inspectionAttachments.inspectionId, inspectionId), eq(inspectionAttachments.clientRef, clientRef)) });
    if (existing) {
      if (existing.status === "UPLOADED") return { attachmentId: existing.id, uploadUrl: null, alreadyUploaded: true };
      return { attachmentId: existing.id, uploadUrl: await presignedUploadUrl(existing.r2Key, existing.contentType), alreadyUploaded: false };
    }
  }
  const project = await db.query.projects.findFirst({ where: eq(projects.id, insp.projectId) });
  const key = buildObjectKey(["projects", project!.code, "inspections", insp.code, KIND_FOLDER[req.kind]], req.fileName);
  const [row] = await db
    .insert(inspectionAttachments)
    .values({
      inspectionId,
      areaId: req.areaId && /^[0-9a-f-]{36}$/i.test(req.areaId) ? (await db.query.inspectionAreas.findFirst({ where: and(eq(inspectionAreas.id, req.areaId), eq(inspectionAreas.inspectionId, inspectionId)) }))?.id ?? null : null,
      kind: req.kind,
      r2Key: key,
      fileName: req.fileName.slice(0, 200),
      contentType: req.contentType,
      size: req.size,
      caption: (req.caption ?? "").slice(0, 500),
      clientRef,
      uploadedById: user.id,
    })
    .returning();
  return { attachmentId: row.id, uploadUrl: await presignedUploadUrl(key, req.contentType), alreadyUploaded: false };
}

/** Marks an upload complete after verifying the object really exists in R2 with the declared size. */
export async function confirmUpload(user: InspectionUser, inspectionId: string, attachmentId: string) {
  const { access } = await getInspectionFor(user, inspectionId);
  if (!access.canEdit) throw new InspectionError("Files can only be added while the inspection is editable.", 403);
  const att = await db.query.inspectionAttachments.findFirst({ where: and(eq(inspectionAttachments.id, attachmentId), eq(inspectionAttachments.inspectionId, inspectionId)) });
  if (!att) throw new InspectionError("Attachment not found", 404);
  if (att.status === "UPLOADED") return att;
  const info = await objectInfo(att.r2Key).catch(() => null);
  if (!info) throw new InspectionError("Upload not found in storage yet – retrying later.", 409);
  if (info.size !== att.size) throw new InspectionError("Uploaded file size does not match – please retry.", 409);
  const [row] = await db.update(inspectionAttachments).set({ status: "UPLOADED" }).where(eq(inspectionAttachments.id, attachmentId)).returning();
  await addNote(inspectionId, "NOTE", `File added: ${att.fileName}`, user);
  return row;
}

export async function updateAttachment(user: InspectionUser, attachmentId: string, patch: { caption?: string; areaId?: string | null; remove?: boolean }) {
  const att = await db.query.inspectionAttachments.findFirst({ where: eq(inspectionAttachments.id, attachmentId) });
  if (!att || att.deletedAt) throw new InspectionError("Attachment not found", 404);
  const { access } = await getInspectionFor(user, att.inspectionId);
  if (!access.canEdit) throw new InspectionError("Files can only be changed while the inspection is editable.", 403);
  if (patch.remove) {
    // Soft delete only – the stored object is kept for the audit trail.
    await db.update(inspectionAttachments).set({ deletedAt: new Date() }).where(eq(inspectionAttachments.id, attachmentId));
    await addNote(att.inspectionId, "NOTE", `File removed: ${att.fileName}`, user);
    return;
  }
  await db
    .update(inspectionAttachments)
    .set({ ...(patch.caption !== undefined ? { caption: patch.caption.slice(0, 500) } : {}), ...(patch.areaId !== undefined ? { areaId: patch.areaId } : {}) })
    .where(eq(inspectionAttachments.id, attachmentId));
}

export async function attachmentDownloadUrl(user: InspectionUser, attachmentId: string, download: boolean) {
  if (!/^[0-9a-f-]{36}$/i.test(attachmentId)) throw new InspectionError("Not found", 404);
  const att = await db.query.inspectionAttachments.findFirst({ where: eq(inspectionAttachments.id, attachmentId) });
  if (!att || att.deletedAt || att.status !== "UPLOADED") throw new InspectionError("Not found", 404);
  await getInspectionFor(user, att.inspectionId);
  if (!r2Configured()) throw new InspectionError("File storage is not configured", 503);
  return presignedDownloadUrl(att.r2Key, 300, download ? att.fileName : undefined);
}

export async function inspectionsForProject(user: InspectionUser, projectId: string) {
  return db.query.siteInspections.findMany({
    where: and(eq(siteInspections.projectId, projectId), visibilityFilter(user), isNull(siteInspections.deletedAt)),
    orderBy: desc(siteInspections.createdAt),
    with: { technician: true },
  });
}

export async function inspectionNotesFor(inspectionId: string) {
  return db.query.inspectionNotes.findMany({ where: eq(inspectionNotes.inspectionId, inspectionId), orderBy: desc(inspectionNotes.createdAt), limit: 200 });
}

export async function submissionsFor(inspectionId: string) {
  return db
    .select({ id: inspectionSubmissions.id, version: inspectionSubmissions.version, createdAt: inspectionSubmissions.createdAt })
    .from(inspectionSubmissions)
    .where(eq(inspectionSubmissions.inspectionId, inspectionId))
    .orderBy(desc(inspectionSubmissions.createdAt));
}

