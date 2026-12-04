/**
 * Technical assessment (Phase 4): Technical Agent analysis of a submitted inspection, the technical BOM,
 * and human validation by the Technical Supervisor.
 *
 *  - Numbers come from application code (lib/technical/calc.ts), never from the AI.
 *  - The AI drafts observations, camera recommendations, risks and accessory suggestions. Its output is
 *    checked against the inspection (unknown areas/photos are discarded) and always labelled as a draft.
 *  - If AI is unavailable the report is still produced from the calculations – nothing is invented.
 *  - Only a person with technical.validate can validate, after completing the checklist.
 */
import { and, count, desc, eq, inArray, like, max } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { agentMessages, inspectionSubmissions, projects, siteInspections, technicalBomItems, technicalReports, technicalValidations } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, getAgent } from "@/lib/agents/registry";
import { enqueueTask, registerTaskHandler, runTaskNow, TASK_TYPES } from "@/lib/agents/tasks";
import { aiConfigured, generateJson } from "@/lib/ai/provider";
import type { SessionUser } from "@/lib/auth";
import { InspectionDocumentSchema, type InspectionDocument } from "@/lib/inspections/model";
import { addNote, listAttachments, returnForRevision } from "@/lib/inspections/service";
import { notify } from "@/lib/log";
import { changeProjectStatus, logProjectActivity } from "@/lib/projects";
import { audit } from "@/lib/security";
import { getSetting } from "@/lib/settings";
import { presignedDownloadUrl, r2Configured } from "@/lib/storage/r2";
import { errorMessage, parseJson } from "@/lib/util";
import { BOM_CATEGORIES, calculatedBom, DEFAULT_DESIGN_INPUTS, technicalCalculations, VALIDATION_CHECKLIST, type BomLine, type DesignInputs, type TechnicalCalculations } from "./calc";

export type TechUser = Pick<SessionUser, "id" | "name" | "permissions">;
const has = (u: TechUser, p: string) => u.permissions.includes(p as never);

export class TechnicalError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const REPORT_STATUS: Record<string, { label: string; tone: string }> = {
  GENERATING: { label: "Generating", tone: "" },
  FOR_VALIDATION: { label: "Awaiting validation", tone: "warn" },
  VALIDATED: { label: "Validated", tone: "ok" },
  SUPERSEDED: { label: "Superseded", tone: "mute" },
  FAILED: { label: "Failed", tone: "bad" },
};
const OPEN_REPORT = ["GENERATING", "FOR_VALIDATION", "FAILED"];
const ANALYZABLE = ["SUBMITTED", "AI_ANALYSIS", "FOR_TECHNICAL_VALIDATION"];

// ───────────────────────── AI output contract ─────────────────────────

const AiAnalysisSchema = z.object({
  summary: z.string().max(4000),
  areaFindings: z
    .array(
      z.object({
        area: z.string(),
        observations: z.array(z.string()).default([]),
        cameraRecommendations: z
          .array(z.object({ label: z.string().default(""), cameraType: z.string().default(""), resolution: z.string().default(""), mounting: z.string().default(""), purpose: z.string().default(""), basis: z.string().default("") }))
          .default([]),
      }),
    )
    .default([]),
  photoObservations: z.array(z.object({ photo: z.number().int(), observation: z.string() })).default([]),
  recommendations: z.array(z.string()).default([]),
  risks: z.array(z.object({ severity: z.enum(["LOW", "MEDIUM", "HIGH"]).catch("MEDIUM"), description: z.string(), mitigation: z.string().default("") })).default([]),
  missingInformation: z.array(z.string()).default([]),
  bomSuggestions: z
    .array(z.object({ category: z.string(), description: z.string().min(2), specification: z.string().default(""), quantity: z.number().positive().max(100000), unit: z.string().default("pc"), basis: z.string().min(3) }))
    .default([]),
});
export type AiAnalysis = z.infer<typeof AiAnalysisSchema> & { photos: { index: number; attachmentId: string; caption: string; area: string }[]; discarded: string[] };

/** Categories that are calculated by code – the AI may not add or override them. */
const CALCULATED_CATEGORIES = new Set(["CAMERA", "RECORDER", "STORAGE", "NETWORK", "CABLE", "CONDUIT", "CONNECTOR", "POWER"]);

export function sanitizeAiAnalysis(raw: z.infer<typeof AiAnalysisSchema>, doc: InspectionDocument, photos: AiAnalysis["photos"]): AiAnalysis {
  const discarded: string[] = [];
  const areaNames = new Map(doc.areas.map((a) => [a.name.trim().toLowerCase(), a.name]));
  const areaFindings = raw.areaFindings.flatMap((f) => {
    const key = f.area.trim().toLowerCase();
    if (key === "general" || key === "site") return [{ ...f, area: "General" }];
    const name = areaNames.get(key);
    if (!name) {
      discarded.push(`Findings for unknown area “${f.area}”`);
      return [];
    }
    return [{ ...f, area: name }];
  });
  const photoObservations = raw.photoObservations.filter((p) => {
    const ok = photos.some((ph) => ph.index === p.photo);
    if (!ok) discarded.push(`Observation for photo #${p.photo}, which was not provided`);
    return ok;
  });
  const bomSuggestions = raw.bomSuggestions.flatMap((b) => {
    const cat = b.category.trim().toUpperCase().replace(/[\s/-]+/g, "_");
    if (CALCULATED_CATEGORIES.has(cat)) {
      discarded.push(`BOM suggestion “${b.description}” (${cat} quantities are calculated from the inspection)`);
      return [];
    }
    return [{ ...b, category: (BOM_CATEGORIES as readonly string[]).includes(cat) ? cat : "OTHER", quantity: Math.round(b.quantity * 1000) / 1000 }];
  });
  return { ...raw, areaFindings, photoObservations, bomSuggestions, photos, discarded };
}

// ───────────────────────── Helpers ─────────────────────────

async function nextCode() {
  const year = new Date().getFullYear();
  const [{ n }] = await db.select({ n: count() }).from(technicalReports).where(like(technicalReports.code, `TR-${year}-%`));
  return `TR-${year}-${String(Number(n) + 1).padStart(4, "0")}`;
}

function deterministicSummary(calc: TechnicalCalculations) {
  const parts = [
    `Design basis: ${calc.cameras.basis} camera(s) (${calc.cameras.basisSource.toLowerCase()})`,
    calc.recorder.channels ? `${calc.recorder.channels}-channel recorder` : null,
    calc.storage.requiredTb ? `${calc.storage.requiredTb} TB storage required${calc.storage.selected ? ` (${calc.storage.selected.drives} × ${calc.storage.selected.hddTb} TB)` : ""}` : null,
    calc.network.switchPorts ? `${calc.network.switchPorts}-port PoE switch` : null,
    `${calc.cabling.totalM} m of cable measured`,
    calc.power.totalW ? `${calc.power.totalW} W load, UPS ≥ ${calc.power.recommendedVA} VA` : null,
  ].filter(Boolean);
  const warnings = calc.checks.filter((c) => c.level === "WARNING").length;
  return `${parts.join("; ")}.${warnings ? ` ${warnings} warning(s) need review.` : ""}`;
}

function requirementsExpandable(requirementsJson: string) {
  return parseJson<{ expandable?: boolean | null }>(requirementsJson, {}).expandable === true;
}

async function snapshotFor(inspectionId: string) {
  const sub = await db.query.inspectionSubmissions.findFirst({ where: eq(inspectionSubmissions.inspectionId, inspectionId), orderBy: desc(inspectionSubmissions.createdAt) });
  if (!sub) throw new TechnicalError("The inspection has no submitted version to analyse.");
  return { sub, doc: InspectionDocumentSchema.parse(JSON.parse(sub.snapshot)) };
}

async function replaceItems(reportId: string, lines: (BomLine & { edited?: boolean })[]) {
  await db.delete(technicalBomItems).where(eq(technicalBomItems.reportId, reportId));
  if (lines.length)
    await db.insert(technicalBomItems).values(
      lines.map((l, i) => ({ reportId, category: l.category, description: l.description, specification: l.specification, quantity: l.quantity, unit: l.unit, basis: l.basis, source: l.source, edited: !!l.edited, sortOrder: i })),
    );
}

// ───────────────────────── Queue & run ─────────────────────────

export async function queueTechnicalAnalysis(inspectionId: string, createdBy: string, projectId?: string | null) {
  return enqueueTask({ agentKey: AGENT_KEYS.SOLUTIONS_ENGINEER, type: TASK_TYPES.TECHNICAL_ANALYSIS, payload: { inspectionId }, projectId, createdBy, dedupeKey: `inspection:${inspectionId}`, priority: 3 });
}

/** "Run analysis now" – queues (or reuses the queued task) and executes it immediately. */
export async function runAnalysisNow(user: TechUser, inspectionId: string) {
  if (!has(user, "technical.validate")) throw new TechnicalError("Only technical reviewers can start an analysis.", 403);
  const insp = await db.query.siteInspections.findFirst({ where: eq(siteInspections.id, inspectionId) });
  if (!insp || insp.deletedAt) throw new TechnicalError("Inspection not found", 404);
  if (!ANALYZABLE.includes(insp.status)) throw new TechnicalError("Only submitted inspections can be analysed.");
  const { id } = await queueTechnicalAnalysis(inspectionId, user.name, insp.projectId);
  const res = await runTaskNow(id);
  if (!res) throw new TechnicalError("The analysis is already running – refresh in a moment.", 409);
  if (res.status !== "SUCCEEDED") throw new TechnicalError(`Analysis did not complete: ${res.detail}`);
  const report = await db.query.technicalReports.findFirst({ where: eq(technicalReports.inspectionId, inspectionId), orderBy: desc(technicalReports.revision) });
  return report!;
}

export async function runTechnicalAnalysis(inspectionId: string, actorLabel = "Technical Agent") {
  const insp = await db.query.siteInspections.findFirst({ where: eq(siteInspections.id, inspectionId) });
  if (!insp || insp.deletedAt) throw new TechnicalError("Inspection not found", 404);
  if (!ANALYZABLE.includes(insp.status)) return `skipped – inspection is ${insp.status.toLowerCase()}`;
  const project = (await db.query.projects.findFirst({ where: eq(projects.id, insp.projectId) }))!;
  const { sub, doc } = await snapshotFor(inspectionId);
  const [inspSettings, techSettings] = await Promise.all([getSetting("inspection"), getSetting("technical")]);

  // Retire earlier open reports for this inspection.
  await db.update(technicalReports).set({ status: "SUPERSEDED" }).where(and(eq(technicalReports.inspectionId, inspectionId), inArray(technicalReports.status, OPEN_REPORT)));
  const [{ rev }] = await db.select({ rev: max(technicalReports.revision) }).from(technicalReports).where(eq(technicalReports.inspectionId, inspectionId));
  const inputs: DesignInputs = { ...DEFAULT_DESIGN_INPUTS, expandable: requirementsExpandable(project.requirements) };

  let report: typeof technicalReports.$inferSelect | undefined;
  for (let attempt = 0; attempt < 3 && !report; attempt++) {
    try {
      [report] = await db
        .insert(technicalReports)
        .values({ code: await nextCode(), projectId: project.id, inspectionId, submissionId: sub.id, inspectionVersion: sub.version, revision: (rev ?? 0) + 1, designInputs: JSON.stringify(inputs), createdBy: actorLabel })
        .returning();
    } catch (e) {
      if (attempt === 2 || !String(e).includes("unique")) throw e;
    }
  }
  const r = report!;
  await db.update(siteInspections).set({ status: "AI_ANALYSIS", statusChangedAt: new Date() }).where(eq(siteInspections.id, inspectionId));
  if (["PLANNING", "SITE_INSPECTION"].includes(project.status)) {
    await changeProjectStatus(project.id, "TECHNICAL_DESIGN", { type: "AGENT", id: AGENT_KEYS.SOLUTIONS_ENGINEER, label: "Technical Agent", system: true }, `technical analysis ${r.code}`);
  }

  try {
    const calc = technicalCalculations(doc, inputs, inspSettings, techSettings);
    const lines: BomLine[] = calculatedBom(doc, calc, inspSettings);

    // ── AI draft ──
    let aiStatus = "UNAVAILABLE";
    let aiError = "";
    let aiModel = "";
    let aiCost = 0;
    let analysis: AiAnalysis | null = null;
    const agent = await getAgent(AGENT_KEYS.SOLUTIONS_ENGINEER);
    if (!aiConfigured()) aiError = "AI provider is not configured.";
    else if (!agent?.active) aiError = "The Technical Agent is inactive.";
    else {
      const photoRows = (await listAttachments(inspectionId)).filter((a) => a.kind === "image" && a.status === "UPLOADED").slice(0, techSettings.maxPhotosForAi);
      const areaName = (id: string | null) => doc.areas.find((a) => a.id === id)?.name ?? "";
      const photos = r2Configured() ? photoRows.map((p, i) => ({ index: i + 1, attachmentId: p.id, caption: p.caption || p.fileName, area: areaName(p.areaId) })) : [];
      const images = r2Configured()
        ? await Promise.all(photoRows.map(async (p) => ({ url: await presignedDownloadUrl((await db.query.inspectionAttachments.findFirst({ where: (t, { eq }) => eq(t.id, p.id) }))!.r2Key, 900), detail: techSettings.photoDetail })))
        : [];
      try {
        const { data, result } = await generateJson(
          {
            purpose: "technical_analysis",
            agentKey: agent.key,
            agentTier: agent.modelTier,
            refs: { projectId: project.id },
            maxTokens: 4000,
            images,
            system: await buildSystemPrompt(
              agent,
              `TASK: Technical analysis of a submitted CCTV site inspection.
Rules for this task:
- Use only the inspection data, calculation results and photos provided. Do not invent measurements, quantities, product models, prices or site conditions.
- All quantities for cameras, recorder, hard drives, switches, cables, conduit, RJ45 connectors and UPS are calculated by the application – do not repeat or change them.
- bomSuggestions are only for items NOT calculated (mounting brackets, junction boxes, enclosures/racks, monitors, accessories). Each needs a basis that cites the inspection (area, camera count, observation or photo number).
- Name areas exactly as given, or use "General". Refer to photos by their number.
- Everything you produce is a draft for the Technical Supervisor.`,
            ),
            prompt: `PROJECT: ${project.code} – ${project.name} (${project.establishmentType || "establishment type not recorded"}, ${project.location || "location not recorded"})
CLIENT REQUIREMENTS (as stated): ${project.requirements}

INSPECTION ${insp.code} v${sub.version} (${doc.header.inspectionType.toLowerCase()}):
${JSON.stringify({ header: doc.header, areas: doc.areas, equipment: doc.equipment, storage: doc.storage, power: doc.power, cableRuns: doc.cables.map((c) => ({ camera: c.cameraLabel, area: areaName(c.areaId), from: c.startPoint, to: c.destination, type: c.cableType, measuredM: c.measuredM, verticalM: c.verticalM, conduit: c.conduitRequired, source: c.source })), cameraSymbolsOnPlans: doc.drawings.flatMap((d) => d.shapes.filter((s) => s.type === "camera").map((s) => ({ plan: d.title, area: areaName(d.areaId), label: s.label, type: s.cameraType, directionDeg: s.rotation, fovDeg: s.fov }))) })}

CALCULATIONS (by the application – authoritative):
${JSON.stringify({ cameras: calc.cameras, recorder: calc.recorder, storage: { requiredTb: calc.storage.requiredTb, selected: calc.storage.selected }, network: calc.network, cabling: { totalM: calc.cabling.totalM, longRuns: calc.cabling.longRuns }, power: { totalW: calc.power.totalW, recommendedVA: calc.power.recommendedVA }, checks: calc.checks })}

PHOTOS: ${photos.length ? photos.map((p) => `#${p.index} ${p.caption}${p.area ? ` (area: ${p.area})` : ""}`).join("; ") : "none provided"}

Return JSON:
{"summary": string, "areaFindings": [{"area": string, "observations": string[], "cameraRecommendations": [{"label": string, "cameraType": string, "resolution": string, "mounting": string, "purpose": string, "basis": string}]}], "photoObservations": [{"photo": number, "observation": string}], "recommendations": string[], "risks": [{"severity": "LOW"|"MEDIUM"|"HIGH", "description": string, "mitigation": string}], "missingInformation": string[], "bomSuggestions": [{"category": string, "description": string, "specification": string, "quantity": number, "unit": string, "basis": string}]}`,
          },
          AiAnalysisSchema,
        );
        analysis = sanitizeAiAnalysis(data, doc, photos);
        aiStatus = "COMPLETED";
        aiModel = result.model;
        aiCost = result.cost;
      } catch (e) {
        aiStatus = "FAILED";
        aiError = errorMessage(e);
      }
    }
    if (analysis) {
      for (const b of analysis.bomSuggestions) lines.push({ category: b.category, description: b.description, specification: b.specification, quantity: b.quantity, unit: b.unit, basis: b.basis, source: "AI_SUGGESTION" });
    }

    // The inspection may have been returned while we were working: never resurrect a stale report.
    const current = await db.query.siteInspections.findFirst({ where: eq(siteInspections.id, inspectionId) });
    const stillValid = current?.status === "AI_ANALYSIS";
    await db
      .update(technicalReports)
      .set({
        status: stillValid ? "FOR_VALIDATION" : "SUPERSEDED",
        aiStatus,
        aiError,
        aiModel,
        aiCost,
        photosAnalyzed: analysis?.photos.length ?? 0,
        summary: analysis?.summary || deterministicSummary(calc),
        calculations: JSON.stringify(calc),
        analysis: JSON.stringify(analysis ?? {}),
      })
      .where(eq(technicalReports.id, r.id));
    await replaceItems(r.id, lines);
    if (!stillValid) return `${r.code} superseded – inspection changed during analysis`;

    await db.update(siteInspections).set({ status: "FOR_TECHNICAL_VALIDATION", statusChangedAt: new Date() }).where(eq(siteInspections.id, inspectionId));
    await addNote(inspectionId, "STATUS", `Technical analysis ${r.code} ready for validation (AI: ${aiStatus.toLowerCase()}).`, null);
    await logProjectActivity(project.id, "AGENT", `Technical Agent prepared ${r.code} (${lines.length} BOM lines, AI ${aiStatus.toLowerCase()}). Awaiting supervisor validation.`, { type: "AGENT", id: AGENT_KEYS.SOLUTIONS_ENGINEER, label: "Technical Agent" });
    await db.insert(agentMessages).values({
      fromAgentKey: AGENT_KEYS.SOLUTIONS_ENGINEER,
      toAgentKey: AGENT_KEYS.CEO,
      projectId: project.id,
      kind: "RESULT",
      content: JSON.stringify({ reportId: r.id, code: r.code, status: "FOR_VALIDATION", aiStatus, warnings: calc.checks.filter((c) => c.level === "WARNING").length, needsHuman: "Technical Supervisor validation" }),
    });
    await notify("IMPORTANT", `Technical report ready: ${r.code}`, `${project.code} – ${project.name}. ${aiStatus === "COMPLETED" ? "AI draft and calculations" : `Calculations only (AI ${aiStatus.toLowerCase()})`} – please validate.`, `/technical/${r.id}`, { roleKey: "TECHNICAL_SUPERVISOR" });
    await audit({ actorType: "AGENT", actorId: AGENT_KEYS.SOLUTIONS_ENGINEER, actorLabel: "Technical Agent", action: "technical.analysis", entityType: "technical_report", entityId: r.id, projectId: project.id, detail: { aiStatus, aiError, lines: lines.length } });
    return `${r.code}: ${lines.length} BOM lines, AI ${aiStatus.toLowerCase()}`;
  } catch (e) {
    await db.update(technicalReports).set({ status: "FAILED", aiError: errorMessage(e) }).where(eq(technicalReports.id, r.id));
    await db.update(siteInspections).set({ status: "SUBMITTED", statusChangedAt: new Date() }).where(and(eq(siteInspections.id, inspectionId), eq(siteInspections.status, "AI_ANALYSIS")));
    throw e;
  }
}

registerTaskHandler(TASK_TYPES.TECHNICAL_ANALYSIS, async (task) => {
  const { inspectionId } = parseJson<{ inspectionId?: string }>(task.payload, {});
  if (!inspectionId) throw new Error("Task payload has no inspectionId");
  return runTechnicalAnalysis(inspectionId, task.createdBy === "system" ? "Technical Agent" : `Technical Agent (requested by ${task.createdBy})`);
});

// ───────────────────────── Reading ─────────────────────────

export async function getReportFor(user: TechUser, id: string) {
  if (!has(user, "technical.view")) throw new TechnicalError("Not found", 404);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new TechnicalError("Not found", 404);
  const report = await db.query.technicalReports.findFirst({ where: eq(technicalReports.id, id), with: { project: { with: { client: true } }, inspection: true, validatedBy: true } });
  if (!report) throw new TechnicalError("Not found", 404);
  const [items, validations] = await Promise.all([
    db.query.technicalBomItems.findMany({ where: eq(technicalBomItems.reportId, id), orderBy: (t, { asc }) => asc(t.sortOrder) }),
    db.query.technicalValidations.findMany({ where: eq(technicalValidations.reportId, id), orderBy: desc(technicalValidations.createdAt) }),
  ]);
  return {
    report,
    items,
    validations,
    calc: parseJson<TechnicalCalculations | null>(report.calculations, null),
    analysis: parseJson<Partial<AiAnalysis>>(report.analysis, {}),
    inputs: { ...DEFAULT_DESIGN_INPUTS, ...parseJson<Partial<DesignInputs>>(report.designInputs, {}) },
    canEdit: has(user, "technical.validate") && report.status === "FOR_VALIDATION",
  };
}

export async function listReports(f: { status?: string } = {}) {
  return db.query.technicalReports.findMany({
    where: f.status ? eq(technicalReports.status, f.status) : inArray(technicalReports.status, ["GENERATING", "FOR_VALIDATION", "VALIDATED", "FAILED"]),
    orderBy: desc(technicalReports.createdAt),
    limit: 300,
    with: { project: { with: { client: true } }, inspection: true, validatedBy: true },
  });
}

/** Submitted inspections that have no report in progress or awaiting validation. */
export async function inspectionsAwaitingAnalysis() {
  const rows = await db.query.siteInspections.findMany({
    where: and(inArray(siteInspections.status, ["SUBMITTED", "AI_ANALYSIS"])),
    with: { project: true },
    orderBy: desc(siteInspections.submittedAt),
  });
  return rows.filter((r) => !r.deletedAt);
}

export async function reportsForInspection(inspectionId: string) {
  return db.query.technicalReports.findMany({ where: eq(technicalReports.inspectionId, inspectionId), orderBy: desc(technicalReports.revision) });
}

// ───────────────────────── Supervisor edits ─────────────────────────

const BomInput = z.object({
  id: z.string().optional(),
  category: z.string().min(1).max(30),
  description: z.string().trim().min(2).max(300),
  specification: z.string().max(500).default(""),
  quantity: z.number().finite().positive().max(1_000_000),
  unit: z.string().trim().min(1).max(20),
  basis: z.string().max(500).default(""),
  source: z.enum(["TECHNICIAN_DATA", "CALCULATED", "AI_SUGGESTION", "SUPERVISOR"]),
});
const InputsSchema = z.object({
  cameraCount: z.number().int().min(0).max(10000).nullable(),
  expandable: z.boolean(),
  raid: z.enum(["NONE", "RAID1", "RAID5", "RAID6"]),
  hddSizeTB: z.number().positive().max(100).nullable(),
  poeWattsPerCamera: z.number().positive().max(100).nullable(),
  uplinkPorts: z.number().int().min(0).max(8),
  remoteViewers: z.number().int().min(0).max(1000).nullable(),
  remoteStreamKbps: z.number().positive().max(100000).nullable(),
});

async function editableReport(user: TechUser, id: string, baseVersion: number) {
  if (!has(user, "technical.validate")) throw new TechnicalError("Only technical reviewers can change a technical report.", 403);
  const report = await db.query.technicalReports.findFirst({ where: eq(technicalReports.id, id) });
  if (!report) throw new TechnicalError("Not found", 404);
  if (report.status !== "FOR_VALIDATION") throw new TechnicalError(`Report is ${REPORT_STATUS[report.status]?.label.toLowerCase() ?? report.status} and cannot be changed.`);
  if (report.version !== baseVersion) throw new TechnicalError("Someone else changed this report – reload to see the latest version.", 409);
  return report;
}

/** Changes design inputs: recalculates, and regenerates the calculated BOM lines the supervisor has not edited. */
export async function updateDesignInputs(user: TechUser, id: string, rawInputs: unknown, baseVersion: number) {
  const report = await editableReport(user, id, baseVersion);
  const parsed = InputsSchema.safeParse(rawInputs);
  if (!parsed.success) throw new TechnicalError(`Invalid design input: ${parsed.error.issues[0].path.join(".")} ${parsed.error.issues[0].message}`);
  const inputs = parsed.data;
  const { doc } = await snapshotFor(report.inspectionId);
  const [inspSettings, techSettings] = await Promise.all([getSetting("inspection"), getSetting("technical")]);
  if (inputs.hddSizeTB !== null && !techSettings.hddSizesTB.includes(inputs.hddSizeTB)) throw new TechnicalError("Choose one of the configured drive sizes.");
  const calc = technicalCalculations(doc, inputs, inspSettings, techSettings);
  const existing = await db.query.technicalBomItems.findMany({ where: eq(technicalBomItems.reportId, id), orderBy: (t, { asc }) => asc(t.sortOrder) });
  const kept = existing.filter((l) => l.edited || l.source === "AI_SUGGESTION" || l.source === "SUPERVISOR");
  const regenerated = calculatedBom(doc, calc, inspSettings).filter((l) => !kept.some((k) => k.edited && k.category === l.category && k.description === l.description));
  await replaceItems(id, [...regenerated, ...kept.map((k) => ({ ...k, source: k.source as BomLine["source"] }))]);
  await db.update(technicalReports).set({ designInputs: JSON.stringify(inputs), calculations: JSON.stringify(calc), version: report.version + 1 }).where(eq(technicalReports.id, id));
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "technical.inputs", entityType: "technical_report", entityId: id, projectId: report.projectId, detail: inputs });
}

export async function saveBom(user: TechUser, id: string, rawItems: unknown, reviewerNotes: string, baseVersion: number) {
  const report = await editableReport(user, id, baseVersion);
  const parsed = z.array(BomInput).max(500).safeParse(rawItems);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new TechnicalError(`BOM line ${Number(i.path[0]) + 1}: ${String(i.path[1] ?? "")} ${i.message}`);
  }
  const before = new Map((await db.query.technicalBomItems.findMany({ where: eq(technicalBomItems.reportId, id) })).map((l) => [l.id, l]));
  const lines = parsed.data.map((l) => {
    const prev = l.id ? before.get(l.id) : undefined;
    if (!prev) return { ...l, category: l.category.toUpperCase(), source: "SUPERVISOR" as const, edited: false };
    const changed = prev.description !== l.description || prev.specification !== l.specification || prev.quantity !== l.quantity || prev.unit !== l.unit || prev.category !== l.category;
    return { ...l, category: l.category.toUpperCase(), source: prev.source as BomLine["source"], basis: changed && !prev.edited ? `${prev.basis}${prev.basis ? " · " : ""}edited by ${user.name}` : l.basis, edited: prev.edited || changed };
  });
  await replaceItems(id, lines);
  await db.update(technicalReports).set({ reviewerNotes: reviewerNotes.slice(0, 5000), version: report.version + 1 }).where(eq(technicalReports.id, id));
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "technical.bom_edit", entityType: "technical_report", entityId: id, projectId: report.projectId, detail: { lines: lines.length } });
}

// ───────────────────────── Decisions ─────────────────────────

export async function validateReport(user: TechUser, id: string, input: { checklist: Record<string, boolean>; notes: string; baseVersion: number }) {
  const report = await editableReport(user, id, input.baseVersion);
  const missing = VALIDATION_CHECKLIST.filter((c) => !input.checklist[c.key]);
  if (missing.length) throw new TechnicalError(`Complete the checklist before validating: ${missing.map((m) => m.label).join("; ")}`);
  const items = await db.query.technicalBomItems.findMany({ where: eq(technicalBomItems.reportId, id), orderBy: (t, { asc }) => asc(t.sortOrder) });
  if (!items.length) throw new TechnicalError("The BOM is empty.");
  const insp = await db.query.siteInspections.findFirst({ where: eq(siteInspections.id, report.inspectionId) });
  if (insp?.status !== "FOR_TECHNICAL_VALIDATION") throw new TechnicalError("The inspection is not awaiting technical validation.");
  const now = new Date();
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(technicalReports)
      .set({ status: "VALIDATED", validatedById: user.id, validatedAt: now, version: report.version + 1 })
      .where(and(eq(technicalReports.id, id), eq(technicalReports.version, input.baseVersion), eq(technicalReports.status, "FOR_VALIDATION")))
      .returning();
    if (!row) throw new TechnicalError("The report changed while validating – reload and try again.", 409);
    await tx.insert(technicalValidations).values({ reportId: id, decision: "VALIDATED", notes: input.notes.trim(), checklist: JSON.stringify(input.checklist), bomSnapshot: JSON.stringify(items), userId: user.id, userLabel: user.name });
    await tx.update(siteInspections).set({ status: "VALIDATED", statusChangedAt: now }).where(eq(siteInspections.id, report.inspectionId));
  });
  const project = await db.query.projects.findFirst({ where: eq(projects.id, report.projectId) });
  await addNote(report.inspectionId, "STATUS", `Validated by ${user.name} via technical report ${report.code}.`, user);
  await logProjectActivity(report.projectId, "APPROVAL", `Technical report ${report.code} validated by ${user.name} (${items.length} BOM lines). Ready for quotation.`, { type: "USER", id: user.id, label: user.name });
  await db.insert(agentMessages).values({ fromAgentKey: AGENT_KEYS.SOLUTIONS_ENGINEER, toAgentKey: AGENT_KEYS.QUOTATION, projectId: report.projectId, kind: "HANDOFF", content: JSON.stringify({ reportId: id, code: report.code, validatedBy: user.name, lines: items.length }) });
  // Step 8: the Quotation Agent prepares a draft quotation from the validated BOM.
  await enqueueTask({ agentKey: AGENT_KEYS.QUOTATION, type: TASK_TYPES.QUOTATION_PREP, payload: { reportId: id }, projectId: report.projectId, createdBy: "system", dedupeKey: `report:${id}`, priority: 4 });
  for (const roleKey of ["OWNER", "ADMIN"]) await notify("IMPORTANT", `Validated BOM ready: ${project?.code ?? ""}`, `${report.code} was validated by ${user.name}. The project is ready for quotation.`, `/technical/${id}`, { roleKey });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "technical.validate", entityType: "technical_report", entityId: id, projectId: report.projectId, detail: { checklist: input.checklist, notes: input.notes } });
}

/** Sends the inspection back to the technician; the report is superseded. */
export async function returnReportToTechnician(user: TechUser, id: string, instructions: string, baseVersion: number) {
  const report = await editableReport(user, id, baseVersion);
  await returnForRevision(user, report.inspectionId, instructions); // also supersedes open reports
  await db.insert(technicalValidations).values({ reportId: id, decision: "RETURNED_TO_TECHNICIAN", notes: instructions.trim(), userId: user.id, userLabel: user.name });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "technical.return", entityType: "technical_report", entityId: id, projectId: report.projectId, detail: { instructions } });
}

/** Discards this draft and runs a fresh analysis of the same submitted inspection. */
export async function rerunAnalysis(user: TechUser, id: string, notes: string, baseVersion: number) {
  const report = await editableReport(user, id, baseVersion);
  await db.insert(technicalValidations).values({ reportId: id, decision: "RERUN_REQUESTED", notes: notes.trim(), userId: user.id, userLabel: user.name });
  return runAnalysisNow(user, report.inspectionId);
}

export { VALIDATION_CHECKLIST };
