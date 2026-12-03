/**
 * Deterministic inspection calculations (client-safe, no I/O).
 * Every formula is shown to the user next to its result, and inputs come only from the inspection.
 */
import type { Area, Cable, InspectionDocument, Power, StorageProfile } from "./model";

export interface CableTypeSetting {
  key: string;
  label: string;
  /** Standard roll / box length in metres; null = sold per metre (no rounding). */
  rollM: number | null;
}

export interface InspectionSettings {
  cableTypes: CableTypeSetting[];
  /** Extra percentage added to the measured total before rounding up to whole rolls. */
  purchaseWastePct: number;
  powerFactor: number;
  inverterEfficiency: number;
  upsHeadroomPct: number;
  batteryVoltage: number;
  /** Default drawing scale for new floor plans. */
  pxPerMeter: number;
}

export const DEFAULT_INSPECTION_SETTINGS: InspectionSettings = {
  cableTypes: [
    { key: "CAT6", label: "UTP Cat6", rollM: 305 },
    { key: "CAT5E", label: "UTP Cat5e", rollM: 305 },
    { key: "CAT6_OUTDOOR", label: "UTP Cat6 outdoor", rollM: 305 },
    { key: "RG59", label: "Coax RG59 + power", rollM: 305 },
    { key: "FIBER", label: "Fiber optic", rollM: null },
    { key: "POWER", label: "Power cable", rollM: null },
  ],
  purchaseWastePct: 10,
  powerFactor: 0.7,
  inverterEfficiency: 0.85,
  upsHeadroomPct: 25,
  batteryVoltage: 12,
  pxPerMeter: 40,
};

const n = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

// ───────────────────────── Cables ─────────────────────────

export function cableRowTotal(c: Pick<Cable, "measuredM" | "verticalM" | "serviceLoopM" | "additionalM">) {
  return r2(n(c.measuredM) + n(c.verticalM) + n(c.serviceLoopM) + n(c.additionalM));
}

export interface CableGroup {
  key: string;
  label: string;
  rows: number;
  measuredM: number;
  allowancesM: number;
  totalM: number;
}

function group(rows: Cable[], keyOf: (c: Cable) => string, labelOf: (k: string) => string): CableGroup[] {
  const map = new Map<string, CableGroup>();
  for (const c of rows) {
    const k = keyOf(c) || "";
    const g = map.get(k) ?? { key: k, label: labelOf(k), rows: 0, measuredM: 0, allowancesM: 0, totalM: 0 };
    g.rows += 1;
    g.measuredM = r2(g.measuredM + n(c.measuredM));
    g.allowancesM = r2(g.allowancesM + n(c.verticalM) + n(c.serviceLoopM) + n(c.additionalM));
    g.totalM = r2(g.totalM + cableRowTotal(c));
    map.set(k, g);
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export interface CablePurchase {
  cableType: string;
  label: string;
  totalM: number;
  withWasteM: number;
  rollM: number | null;
  rolls: number | null;
  purchaseM: number;
}

export function cableSummary(doc: Pick<InspectionDocument, "cables" | "areas">, settings: InspectionSettings) {
  const areaById = new Map<string, Area>(doc.areas.map((a) => [a.id, a]));
  const typeLabel = (k: string) => settings.cableTypes.find((t) => t.key === k)?.label ?? (k || "Unspecified type");
  const rows = doc.cables;
  const byType = group(rows, (c) => c.cableType, typeLabel);
  const purchases: CablePurchase[] = byType.map((g) => {
    const rollM = settings.cableTypes.find((t) => t.key === g.key)?.rollM ?? null;
    const withWasteM = r2(g.totalM * (1 + settings.purchaseWastePct / 100));
    const rolls = rollM ? Math.ceil(withWasteM / rollM - 1e-9) : null;
    return { cableType: g.key, label: g.label, totalM: g.totalM, withWasteM, rollM, rolls, purchaseM: rollM && rolls !== null ? rolls * rollM : Math.ceil(withWasteM) };
  });
  return {
    rows: rows.length,
    missingMeasurement: rows.filter((c) => c.measuredM === null).length,
    measuredM: r2(rows.reduce((s, c) => s + n(c.measuredM), 0)),
    allowancesM: r2(rows.reduce((s, c) => s + n(c.verticalM) + n(c.serviceLoopM) + n(c.additionalM), 0)),
    totalM: r2(rows.reduce((s, c) => s + cableRowTotal(c), 0)),
    conduitM: r2(rows.filter((c) => c.conduitRequired).reduce((s, c) => s + cableRowTotal(c), 0)),
    byCamera: group(rows, (c) => c.cameraLabel.trim(), (k) => k || "No camera label"),
    byArea: group(rows, (c) => c.areaId ?? "", (k) => areaById.get(k)?.name || "No area"),
    byBuilding: group(rows, (c) => (c.areaId ? areaById.get(c.areaId)?.building ?? "" : ""), (k) => k || "No building"),
    byType,
    purchases,
    formula: `Row total = measured run + vertical + service loop + additional. Purchase = total × (1 + ${settings.purchaseWastePct}% waste), rounded up to whole rolls.`,
  };
}

// ───────────────────────── Storage ─────────────────────────

export interface StorageResult {
  id: string;
  label: string;
  ok: boolean;
  missing: string[];
  hoursPerDay: number;
  activityFactor: number;
  perCameraGbPerDay: number;
  totalGbPerDay: number;
  totalTb: number;
  bandwidthMbps: number;
  formula: string;
}

/** GB = bitrate(kbps) × 1000 ÷ 8 × 3600 × hours/day × activity × cameras × retention days ÷ 10⁹ */
export function storageRequirement(p: StorageProfile): StorageResult {
  const missing: string[] = [];
  if (!p.cameras) missing.push("number of cameras");
  if (p.bitrateKbps === null || p.bitrateKbps <= 0) missing.push("bitrate (kbps)");
  if (p.retentionDays === null || p.retentionDays <= 0) missing.push("retention days");
  if (p.mode === "MOTION" && p.activityPct === null) missing.push("motion activity %");
  if (p.mode === "SCHEDULED" && p.hoursPerDay === null) missing.push("recording hours per day");
  const hoursPerDay = p.mode === "SCHEDULED" ? n(p.hoursPerDay) : 24;
  const activityFactor = p.mode === "MOTION" ? n(p.activityPct) / 100 : 1;
  const bytesPerSecond = (n(p.bitrateKbps) * 1000) / 8;
  const perCameraGbPerDay = (bytesPerSecond * 3600 * hoursPerDay * activityFactor) / 1e9;
  const totalGbPerDay = perCameraGbPerDay * n(p.cameras);
  const totalGb = totalGbPerDay * n(p.retentionDays);
  return {
    id: p.id,
    label: p.label || "Recording profile",
    ok: missing.length === 0,
    missing,
    hoursPerDay,
    activityFactor,
    perCameraGbPerDay: r2(perCameraGbPerDay),
    totalGbPerDay: r2(totalGbPerDay),
    totalTb: Math.round((totalGb / 1000) * 1000) / 1000,
    bandwidthMbps: r2((n(p.bitrateKbps) * n(p.cameras)) / 1000),
    formula: `${n(p.bitrateKbps)} kbps × 1000 ÷ 8 × 3600 s × ${hoursPerDay} h × ${Math.round(activityFactor * 100)}% × ${n(p.cameras)} cameras × ${n(p.retentionDays)} days ÷ 10⁹ = ${r2(totalGb)} GB`,
  };
}

export function storageSummary(profiles: StorageProfile[]) {
  const results = profiles.map(storageRequirement);
  const valid = results.filter((r) => r.ok);
  return {
    results,
    totalTb: Math.round(valid.reduce((s, r) => s + r.totalTb, 0) * 1000) / 1000,
    bandwidthMbps: r2(valid.reduce((s, r) => s + r.bandwidthMbps, 0)),
    incomplete: results.length - valid.length,
  };
}

// ───────────────────────── Power ─────────────────────────

export function powerSummary(power: Power, settings: InspectionSettings) {
  const pf = power.powerFactor ?? settings.powerFactor;
  const batteryV = power.batteryVoltage ?? settings.batteryVoltage;
  const missingWatts = power.items.filter((i) => i.watts === null).length;
  const totalW = r2(power.items.reduce((s, i) => s + n(i.watts) * n(i.quantity), 0));
  const totalVA = pf > 0 ? r2(totalW / pf) : 0;
  const recommendedVA = Math.ceil(totalVA * (1 + settings.upsHeadroomPct / 100));
  const hours = n(power.backupMinutes) / 60;
  const loadWh = r2(totalW * hours);
  const batteryWh = settings.inverterEfficiency > 0 ? r2(loadWh / settings.inverterEfficiency) : 0;
  const batteryAh = batteryV > 0 ? r2(batteryWh / batteryV) : 0;
  return {
    totalW,
    totalVA,
    recommendedVA,
    loadWh,
    batteryWh,
    batteryAh,
    powerFactor: pf,
    batteryVoltage: batteryV,
    missingWatts,
    hasBackupTarget: power.backupMinutes !== null && power.backupMinutes > 0,
    formula: `VA = ${totalW} W ÷ PF ${pf}; UPS size = VA × (1 + ${settings.upsHeadroomPct}% headroom). Battery Wh = W × ${r2(hours)} h ÷ ${settings.inverterEfficiency} inverter efficiency; Ah = Wh ÷ ${batteryV} V.`,
  };
}

// ───────────────────────── Drawings ─────────────────────────

export function segmentLengthPx(points: number[]) {
  let len = 0;
  for (let i = 2; i + 1 < points.length; i += 2) len += Math.hypot(points[i] - points[i - 2], points[i + 1] - points[i - 1]);
  return len;
}
/** Scaled length in metres – for display only; never stored as a measurement. */
export function scaledMeters(points: number[], pxPerMeter: number | null) {
  return pxPerMeter && pxPerMeter > 0 ? r2(segmentLengthPx(points) / pxPerMeter) : null;
}

export function countCameras(doc: Pick<InspectionDocument, "drawings">) {
  return doc.drawings.filter((d) => d.kind === "FLOORPLAN").reduce((s, d) => s + d.shapes.filter((x) => x.type === "camera").length, 0);
}

// ───────────────────────── Completeness ─────────────────────────

export interface Completeness {
  blockers: string[];
  warnings: string[];
  ready: boolean;
}

/** Deterministic checks run before submission (and shown live in the Review tab). */
export function checkCompleteness(doc: InspectionDocument, ctx: { photoCount: number }): Completeness {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const h = doc.header;
  if (!h.inspectionDate) blockers.push("Inspection date is not set.");
  if (doc.areas.length === 0) blockers.push("Add at least one area (building / floor / room or outdoor area).");
  doc.areas.forEach((a, i) => {
    const name = a.name || `Area ${i + 1}`;
    if (!a.name.trim()) blockers.push(`Area ${i + 1} has no name.`);
    if (!a.measurementSource) blockers.push(`${name}: select where the measurements came from.`);
    if (a.lengthM === null || a.widthM === null) warnings.push(`${name}: length / width not recorded.`);
    if (a.plannedCameras === null) warnings.push(`${name}: planned number of cameras not recorded.`);
  });
  const plannedCameras = doc.areas.reduce((s, a) => s + n(a.plannedCameras), 0);
  const drawnCameras = countCameras(doc);
  if (plannedCameras === 0 && drawnCameras === 0) blockers.push("No camera positions: enter planned cameras per area or place cameras on a floor plan.");
  if (plannedCameras > 0 && drawnCameras > 0 && plannedCameras !== drawnCameras)
    warnings.push(`Planned cameras in areas (${plannedCameras}) differ from cameras on floor plans (${drawnCameras}).`);
  if (doc.cables.length === 0) blockers.push("Add cable measurements (one row per cable run).");
  doc.cables.forEach((c, i) => {
    const name = c.cameraLabel || `Cable row ${i + 1}`;
    if (c.measuredM === null) blockers.push(`${name}: measured cable length is missing.`);
    if (!c.cableType) blockers.push(`${name}: cable type is missing.`);
    if (!c.source) warnings.push(`${name}: measurement source not recorded.`);
  });
  if (h.inspectionType === "PHYSICAL" && doc.drawings.filter((d) => d.kind === "FLOORPLAN").length === 0) warnings.push("No floor plan sketch.");
  if (h.inspectionType === "PHYSICAL" && ctx.photoCount === 0) warnings.push("No site photos uploaded.");
  if (doc.storage.length === 0) warnings.push("No recording / storage requirement recorded.");
  else {
    const s = storageSummary(doc.storage);
    if (s.incomplete) warnings.push(`${s.incomplete} storage profile(s) are incomplete.`);
  }
  if (doc.power.items.length === 0) warnings.push("No power load recorded.");
  else if (doc.power.items.some((i) => i.watts === null)) warnings.push("Some power items have no wattage.");
  if (doc.power.upsRequired && !doc.power.backupMinutes) warnings.push("UPS required but no backup duration recorded.");
  if (h.internetAvailable === null) warnings.push("Internet availability not recorded.");
  if (!h.equipmentLocation.trim()) warnings.push("NVR / equipment location not recorded.");
  return { blockers, warnings, ready: blockers.length === 0 };
}
