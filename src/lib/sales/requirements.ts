import { z } from "zod";

const nullableNum = z.union([z.number(), z.null()]).default(null);
const nullableBool = z.union([z.boolean(), z.null()]).default(null);

export const RequirementsSchema = z.object({
  propertyType: z.string().default(""),
  siteAddress: z.string().default(""),
  areas: z
    .array(
      z.object({
        name: z.string(),
        environment: z.enum(["indoor", "outdoor", "mixed", "unknown"]).default("unknown"),
        cameras: z.union([z.number(), z.null()]).default(null),
        notes: z.string().default(""),
      }),
    )
    .default([]),
  approxCameraCount: nullableNum,
  recordingDays: nullableNum,
  resolution: z.string().default(""),
  remoteViewing: nullableBool,
  nightVision: nullableBool,
  audio: nullableBool,
  existingCabling: z.string().default(""),
  approxCableMeters: nullableNum,
  budgetRange: z.string().default(""),
  timeline: z.string().default(""),
  notes: z.string().default(""),
});
export type Requirements = z.infer<typeof RequirementsSchema>;

export function parseRequirements(json: string): Requirements {
  try {
    return RequirementsSchema.parse(JSON.parse(json || "{}"));
  } catch {
    return RequirementsSchema.parse({});
  }
}

/** Merge newly extracted requirements without overwriting known values with blanks. */
export function mergeRequirements(base: Requirements, update: Partial<Requirements>): Requirements {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(update)) {
    if (v === null || v === undefined || v === "") continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return RequirementsSchema.parse(out);
}

export function cameraEstimate(r: Requirements) {
  const fromAreas = r.areas.reduce((a, x) => a + (x.cameras ?? 0), 0);
  return fromAreas || r.approxCameraCount || 0;
}

/** Requirements are sufficient for a technical design when we know the site type, coverage and retention. */
export function missingForDesign(r: Requirements) {
  const missing: string[] = [];
  if (!r.propertyType) missing.push("property type");
  if (!cameraEstimate(r) && r.areas.length === 0) missing.push("areas to cover / number of cameras");
  if (r.recordingDays === null) missing.push("recording retention (days)");
  if (r.remoteViewing === null) missing.push("remote viewing (yes/no)");
  return missing;
}

export function summarizeRequirements(r: Requirements) {
  const parts = [
    r.propertyType && `Property: ${r.propertyType}`,
    r.siteAddress && `Site: ${r.siteAddress}`,
    cameraEstimate(r) ? `Cameras: ~${cameraEstimate(r)}` : "",
    r.areas.length ? `Areas: ${r.areas.map((a) => `${a.name}${a.cameras ? ` (${a.cameras})` : ""}${a.environment !== "unknown" ? ` [${a.environment}]` : ""}`).join(", ")}` : "",
    r.recordingDays !== null ? `Retention: ${r.recordingDays} days` : "",
    r.resolution && `Resolution: ${r.resolution}`,
    r.remoteViewing !== null ? `Remote viewing: ${r.remoteViewing ? "yes" : "no"}` : "",
    r.nightVision !== null ? `Night vision: ${r.nightVision ? "yes" : "no"}` : "",
    r.audio !== null ? `Audio: ${r.audio ? "yes" : "no"}` : "",
    r.existingCabling && `Existing cabling: ${r.existingCabling}`,
    r.approxCableMeters !== null ? `Cable: ~${r.approxCableMeters} m` : "",
    r.budgetRange && `Budget: ${r.budgetRange}`,
    r.timeline && `Timeline: ${r.timeline}`,
    r.notes && `Notes: ${r.notes}`,
  ].filter(Boolean);
  return parts.join(" · ");
}
