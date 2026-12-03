"use server";
import { requirePermission } from "@/lib/auth";
import { DEFAULT_INSPECTION_SETTINGS, type CableTypeSetting } from "@/lib/inspections/calc";
import { addUserNote, archiveInspection, assignInspection, createInspection, returnForRevision, submitInspection } from "@/lib/inspections/service";
import { audit } from "@/lib/security";
import { getSetting, setSetting } from "@/lib/settings";
import { num, run, str } from "./helpers";

export async function createInspectionAction(fd: FormData) {
  const user = await requirePermission("inspections.manage", "inspections.edit_assigned");
  let id = "";
  const projectId = str(fd, "projectId");
  await run(
    `/inspections/new?project=${encodeURIComponent(projectId)}`,
    async () => {
      const type = str(fd, "inspectionType");
      const insp = await createInspection(user, {
        projectId,
        inspectionType: type === "REMOTE" ? "REMOTE" : "PHYSICAL",
        inspectionDate: str(fd, "inspectionDate"),
        category: str(fd, "category"),
        assignedTechnicianId: str(fd, "assignedTechnicianId") || null,
      });
      id = insp.id;
    },
    () => `/inspections/${id}?ok=${encodeURIComponent("Inspection created")}`,
  );
}

export async function submitInspectionAction(fd: FormData) {
  const user = await requirePermission("inspections.manage", "inspections.edit_assigned");
  const id = str(fd, "inspectionId");
  await run(`/inspections/${id}?tab=review`, async () => {
    await submitInspection(user, id);
    return "Inspection submitted for technical review";
  });
}

export async function returnInspectionAction(fd: FormData) {
  const user = await requirePermission("inspections.validate");
  const id = str(fd, "inspectionId");
  await run(`/inspections/${id}`, async () => {
    await returnForRevision(user, id, str(fd, "instructions"));
    return "Returned to the technician for revision";
  });
}

export async function assignInspectionAction(fd: FormData) {
  const user = await requirePermission("inspections.manage");
  const id = str(fd, "inspectionId");
  await run(`/inspections/${id}`, async () => {
    await assignInspection(user, id, str(fd, "technicianId") || null);
    return "Assignment updated";
  });
}

export async function archiveInspectionAction(fd: FormData) {
  const user = await requirePermission("inspections.manage");
  const id = str(fd, "inspectionId");
  const restore = str(fd, "restore") === "1";
  await run(`/inspections/${id}`, async () => {
    await archiveInspection(user, id, str(fd, "reason"), restore);
    return restore ? "Inspection restored" : "Inspection archived";
  });
}

export async function addInspectionNoteAction(fd: FormData) {
  const user = await requirePermission("inspections.view", "inspections.edit_assigned", "inspections.manage");
  const id = str(fd, "inspectionId");
  await run(`/inspections/${id}?tab=notes`, async () => {
    await addUserNote(user, id, str(fd, "content"));
    return "Note added";
  });
}

/** Settings → Inspections (admin). Cable types are one per line: KEY | Label | roll length in m (blank = per metre). */
export async function saveInspectionSettingsAction(fd: FormData) {
  const user = await requirePermission("settings.manage");
  await run("/settings?tab=inspection", async () => {
    const current = await getSetting("inspection");
    const cableTypes: CableTypeSetting[] = str(fd, "cableTypes")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [key, label, roll] = line.split("|").map((x) => x.trim());
        if (!key || !/^[A-Z0-9_]{1,30}$/.test(key)) throw new Error(`Invalid cable type key in "${line}" (use A–Z, 0–9, _)`);
        const rollM = roll ? Number(roll) : null;
        if (rollM !== null && (!Number.isFinite(rollM) || rollM <= 0)) throw new Error(`Invalid roll length in "${line}"`);
        return { key, label: label || key, rollM };
      });
    const pick = (k: string, min: number, max: number, fallback: number) => {
      const v = num(fd, k);
      if (v === null) return fallback;
      if (v < min || v > max) throw new Error(`${k} must be between ${min} and ${max}`);
      return v;
    };
    const next = {
      cableTypes: cableTypes.length ? cableTypes : DEFAULT_INSPECTION_SETTINGS.cableTypes,
      purchaseWastePct: pick("purchaseWastePct", 0, 100, current.purchaseWastePct),
      powerFactor: pick("powerFactor", 0.3, 1, current.powerFactor),
      inverterEfficiency: pick("inverterEfficiency", 0.3, 1, current.inverterEfficiency),
      upsHeadroomPct: pick("upsHeadroomPct", 0, 200, current.upsHeadroomPct),
      batteryVoltage: pick("batteryVoltage", 1, 1000, current.batteryVoltage),
      pxPerMeter: pick("pxPerMeter", 1, 1000, current.pxPerMeter),
    };
    await setSetting("inspection", next);
    await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "settings.inspection", detail: next });
    return "Inspection settings saved";
  });
}
