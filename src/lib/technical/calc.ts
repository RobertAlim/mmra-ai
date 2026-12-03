/**
 * Deterministic technical design calculations (client-safe, no I/O).
 * Inputs: the submitted inspection document, configurable standard sizes, and supervisor-editable design inputs.
 * The AI never computes these numbers; every result carries its formula.
 */
import { cableSummary, countCameras, powerSummary, storageSummary, type InspectionSettings } from "@/lib/inspections/calc";
import type { InspectionDocument } from "@/lib/inspections/model";

export interface TechnicalSettings {
  nvrChannelSizes: number[];
  switchPortSizes: number[];
  hddSizesTB: number[];
  /** RAID / file-system / reserve overhead added to the raw recording requirement. */
  storageOverheadPct: number;
  /** Spare channel capacity when the client wants an expandable system. */
  expansionPct: number;
  /** Copper Ethernet run limit (100 m channel incl. patch cords → 90 m permanent link). */
  maxCopperRunM: number;
  poeHeadroomPct: number;
  /** Mounting height above which lifting equipment is flagged. */
  workAtHeightM: number;
  maxPhotosForAi: number;
  photoDetail: "low" | "high" | "auto";
  autoAnalyzeOnSubmit: boolean;
}

export const DEFAULT_TECHNICAL_SETTINGS: TechnicalSettings = {
  nvrChannelSizes: [4, 8, 16, 32, 64, 128],
  switchPortSizes: [4, 8, 16, 24, 48],
  hddSizesTB: [2, 4, 6, 8, 10, 12, 16],
  storageOverheadPct: 10,
  expansionPct: 20,
  maxCopperRunM: 90,
  poeHeadroomPct: 25,
  workAtHeightM: 6,
  maxPhotosForAi: 8,
  photoDetail: "auto",
  autoAnalyzeOnSubmit: true,
};

export type Raid = "NONE" | "RAID1" | "RAID5" | "RAID6";

/** Values the Technical Supervisor may set; null = not decided / derived. */
export interface DesignInputs {
  cameraCount: number | null;
  expandable: boolean;
  raid: Raid;
  hddSizeTB: number | null;
  /** Per-camera PoE consumption from the selected camera's datasheet. */
  poeWattsPerCamera: number | null;
  uplinkPorts: number;
  remoteViewers: number | null;
  remoteStreamKbps: number | null;
}

export const DEFAULT_DESIGN_INPUTS: DesignInputs = { cameraCount: null, expandable: false, raid: "NONE", hddSizeTB: null, poeWattsPerCamera: null, uplinkPorts: 1, remoteViewers: null, remoteStreamKbps: null };

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const r3 = (v: number) => Math.round((v + Number.EPSILON) * 1000) / 1000;
const nextSize = (need: number, sizes: number[]) => [...sizes].sort((a, b) => a - b).find((s) => s >= need) ?? null;

export function isCopper(cableType: string, label = "") {
  return /^CAT/i.test(cableType) || /utp|ftp|cat\s?\d/i.test(label);
}

export function hddOption(requiredTb: number, sizeTb: number, raid: Raid) {
  const data = Math.max(1, Math.ceil(requiredTb / sizeTb - 1e-9));
  let drives = data;
  let usable = data * sizeTb;
  if (raid === "RAID1") {
    drives = data * 2;
    usable = data * sizeTb;
  } else if (raid === "RAID5") {
    drives = Math.max(3, data + 1);
    usable = (drives - 1) * sizeTb;
  } else if (raid === "RAID6") {
    drives = Math.max(4, data + 2);
    usable = (drives - 2) * sizeTb;
  }
  return { hddTb: sizeTb, drives, usableTb: usable };
}

export interface Check {
  level: "WARNING" | "INFO";
  message: string;
}

export function technicalCalculations(doc: InspectionDocument, inputs: DesignInputs, insp: InspectionSettings, tech: TechnicalSettings) {
  const checks: Check[] = [];

  // ── Cameras ──
  const planned = doc.areas.reduce((s, a) => s + (a.plannedCameras ?? 0), 0);
  const drawn = countCameras(doc);
  const proposedEquipment = doc.equipment.filter((e) => e.status === "PROPOSED" && e.category === "CAMERA").reduce((s, e) => s + e.quantity, 0);
  let basis = planned;
  let basisSource: "OVERRIDE" | "PLANNED" | "DRAWINGS" | "EQUIPMENT" = "PLANNED";
  if (inputs.cameraCount !== null) {
    basis = inputs.cameraCount;
    basisSource = "OVERRIDE";
  } else if (!planned && drawn) {
    basis = drawn;
    basisSource = "DRAWINGS";
  } else if (!planned && !drawn && proposedEquipment) {
    basis = proposedEquipment;
    basisSource = "EQUIPMENT";
  }
  const counts = [planned, drawn, proposedEquipment].filter((x) => x > 0);
  const mismatch = new Set(counts).size > 1;
  if (mismatch) checks.push({ level: "WARNING", message: `Camera counts differ: planned in areas ${planned}, on floor plans ${drawn}, proposed equipment ${proposedEquipment}. Confirm the design count.` });
  const drawnByArea = new Map<string, number>();
  for (const d of doc.drawings) if (d.kind === "FLOORPLAN" && d.areaId) drawnByArea.set(d.areaId, (drawnByArea.get(d.areaId) ?? 0) + d.shapes.filter((s) => s.type === "camera").length);
  const byArea = doc.areas.map((a) => ({ areaId: a.id, area: a.name, areaType: a.areaType, planned: a.plannedCameras ?? 0, drawn: drawnByArea.get(a.id) ?? 0 }));
  for (const a of byArea) if (a.planned && a.drawn && a.planned !== a.drawn) checks.push({ level: "INFO", message: `${a.area}: ${a.planned} camera(s) planned but ${a.drawn} drawn on its floor plan.` });

  // ── Recorder ──
  const exp = inputs.expandable ? tech.expansionPct : 0;
  const requiredChannels = Math.ceil(basis * (1 + exp / 100) - 1e-9);
  const channels = basis > 0 ? nextSize(requiredChannels, tech.nvrChannelSizes) : null;
  if (basis > 0 && channels === null) checks.push({ level: "WARNING", message: `${requiredChannels} channels exceed the largest configured recorder (${Math.max(...tech.nvrChannelSizes)}); plan multiple recorders or a VMS.` });

  // ── Storage ──
  const st = storageSummary(doc.storage);
  const requiredTb = r3(st.totalTb * (1 + tech.storageOverheadPct / 100));
  const options = st.totalTb > 0 ? tech.hddSizesTB.map((sz) => hddOption(requiredTb, sz, inputs.raid)) : [];
  const auto = [...options].sort((a, b) => a.drives - b.drives || a.hddTb - b.hddTb)[0] ?? null;
  const selected = inputs.hddSizeTB !== null ? options.find((o) => o.hddTb === inputs.hddSizeTB) ?? null : auto;
  if (st.incomplete) checks.push({ level: "WARNING", message: `${st.incomplete} storage profile(s) in the inspection are incomplete and excluded from storage sizing.` });
  if (!doc.storage.length) checks.push({ level: "WARNING", message: "No recording profile in the inspection – storage cannot be sized." });
  const storageCams = doc.storage.reduce((s, p) => s + (p.cameras ?? 0), 0);
  if (doc.storage.length && basis && storageCams !== basis) checks.push({ level: "WARNING", message: `Recording profiles cover ${storageCams} camera(s) but the design count is ${basis}.` });

  // ── Network / PoE ──
  const poeCams = doc.equipment.some((e) => e.status === "PROPOSED" && e.category === "CAMERA" && e.poe !== null)
    ? doc.equipment.filter((e) => e.status === "PROPOSED" && e.category === "CAMERA" && e.poe).reduce((s, e) => s + e.quantity, 0)
    : basis; // PoE not recorded per camera: assume IP/PoE design for every camera (flagged below)
  if (!doc.equipment.some((e) => e.status === "PROPOSED" && e.category === "CAMERA" && e.poe !== null) && basis) checks.push({ level: "INFO", message: "PoE was not recorded per camera; all design cameras are assumed to be PoE IP cameras." });
  const portsNeeded = poeCams + Math.max(0, inputs.uplinkPorts);
  const switchPorts = poeCams > 0 ? nextSize(portsNeeded, tech.switchPortSizes) : null;
  if (poeCams > 0 && switchPorts === null) checks.push({ level: "WARNING", message: `${portsNeeded} ports exceed the largest configured switch (${Math.max(...tech.switchPortSizes)}); use multiple switches.` });
  const poeBudgetW = inputs.poeWattsPerCamera !== null ? r2(poeCams * inputs.poeWattsPerCamera) : null;
  const poeBudgetWithHeadroomW = poeBudgetW !== null ? Math.ceil(poeBudgetW * (1 + tech.poeHeadroomPct / 100)) : null;
  if (poeCams > 0 && inputs.poeWattsPerCamera === null) checks.push({ level: "INFO", message: "Enter the per-camera PoE wattage (camera datasheet) to size the PoE budget." });
  const remoteUploadMbps = inputs.remoteViewers !== null && inputs.remoteStreamKbps !== null ? r2((inputs.remoteViewers * inputs.remoteStreamKbps) / 1000) : null;
  if (doc.header.internetAvailable === false && (inputs.remoteViewers ?? 0) > 0) checks.push({ level: "WARNING", message: "Remote viewing is planned but the site has no internet connection." });
  if (st.bandwidthMbps > 0.7 * 100) checks.push({ level: "INFO", message: `Recording bandwidth ${st.bandwidthMbps} Mbps – use gigabit uplinks between switch and recorder.` });

  // ── Cabling ──
  const cs = cableSummary(doc, insp);
  const typeLabel = (k: string) => insp.cableTypes.find((t) => t.key === k)?.label ?? k;
  const copperRuns = doc.cables.filter((c) => isCopper(c.cableType, typeLabel(c.cableType)));
  const longRuns = copperRuns
    .map((c) => ({ label: c.cameraLabel || "(no label)", cableType: typeLabel(c.cableType), totalM: r2((c.measuredM ?? 0) + (c.verticalM ?? 0) + (c.serviceLoopM ?? 0) + (c.additionalM ?? 0)) }))
    .filter((r) => r.totalM > tech.maxCopperRunM);
  for (const r of longRuns) checks.push({ level: "WARNING", message: `${r.label}: copper run ${r.totalM} m exceeds ${tech.maxCopperRunM} m – use fiber, a PoE extender or a closer switch.` });
  if (cs.missingMeasurement) checks.push({ level: "WARNING", message: `${cs.missingMeasurement} cable run(s) have no measured length.` });

  // ── Power ──
  const power = powerSummary(doc.power, insp);
  if (doc.power.upsRequired && !doc.power.backupMinutes) checks.push({ level: "WARNING", message: "UPS required but no backup duration recorded." });

  // ── Site checks ──
  for (const a of doc.areas) {
    if (a.heightM !== null && a.heightM > tech.workAtHeightM) checks.push({ level: "INFO", message: `${a.name}: mounting height ${a.heightM} m – plan lifting equipment / work-at-height safety.` });
  }
  const outdoorCams = byArea.filter((a) => a.areaType === "OUTDOOR").reduce((s, a) => s + a.planned, 0);
  if (outdoorCams > 0 && !doc.equipment.some((e) => e.placement === "OUTDOOR")) checks.push({ level: "INFO", message: `${outdoorCams} outdoor camera(s) planned: specify weatherproof (IP66/67) housings and night vision.` });
  if (doc.header.internetAvailable === null) checks.push({ level: "INFO", message: "Internet availability was not recorded." });

  return {
    cameras: { planned, drawn, proposedEquipment, basis, basisSource, mismatch, byArea },
    recorder: { expansionPct: exp, requiredChannels, channels, formula: `${basis} cameras × (1 + ${exp}% expansion) = ${requiredChannels} channels → next standard size ${channels ?? "n/a"}` },
    storage: {
      rawTb: st.totalTb,
      overheadPct: tech.storageOverheadPct,
      requiredTb,
      raid: inputs.raid,
      options,
      selected,
      bandwidthMbps: st.bandwidthMbps,
      formula: `${st.totalTb} TB recording × (1 + ${tech.storageOverheadPct}% overhead) = ${requiredTb} TB; drives = ⌈required ÷ drive size⌉${inputs.raid === "NONE" ? "" : ` + ${inputs.raid} parity/mirror`}`,
    },
    network: {
      poeCameras: poeCams,
      uplinkPorts: inputs.uplinkPorts,
      portsNeeded,
      switchPorts,
      poeBudgetW,
      poeBudgetWithHeadroomW,
      recordingMbps: st.bandwidthMbps,
      remoteUploadMbps,
      formula: `Ports = ${poeCams} PoE cameras + ${inputs.uplinkPorts} uplink = ${portsNeeded} → ${switchPorts ?? "n/a"}-port switch${poeBudgetW !== null ? `; PoE = ${poeCams} × ${inputs.poeWattsPerCamera} W = ${poeBudgetW} W (+${tech.poeHeadroomPct}% → ${poeBudgetWithHeadroomW} W)` : ""}`,
    },
    cabling: { runs: cs.rows, copperRuns: copperRuns.length, totalM: cs.totalM, conduitM: cs.conduitM, purchases: cs.purchases, longRuns, missingMeasurement: cs.missingMeasurement, formula: cs.formula },
    power: { ...power, upsRequired: doc.power.upsRequired, backupMinutes: doc.power.backupMinutes },
    checks,
  };
}
export type TechnicalCalculations = ReturnType<typeof technicalCalculations>;

export interface BomLine {
  category: string;
  description: string;
  specification: string;
  quantity: number;
  unit: string;
  basis: string;
  source: "TECHNICIAN_DATA" | "CALCULATED" | "AI_SUGGESTION" | "SUPERVISOR";
}

export const BOM_CATEGORIES = ["CAMERA", "RECORDER", "STORAGE", "NETWORK", "CABLE", "CONDUIT", "CONNECTOR", "POWER", "MOUNTING", "ENCLOSURE", "ACCESSORY", "LABOR_NOTE", "OTHER"] as const;

/** BOM lines that follow directly from the inspection and the calculations. */
export function calculatedBom(doc: InspectionDocument, calc: TechnicalCalculations, insp: InspectionSettings): BomLine[] {
  const lines: BomLine[] = [];
  const proposed = doc.equipment.filter((e) => e.status === "PROPOSED" && e.category === "CAMERA" && e.quantity > 0);
  if (proposed.length) {
    const groups = new Map<string, { qty: number; e: (typeof proposed)[number] }>();
    for (const e of proposed) {
      const k = [e.cameraType, e.resolution, e.placement, e.nightVision, e.poe].join("|");
      const g = groups.get(k);
      groups.set(k, { qty: (g?.qty ?? 0) + e.quantity, e });
    }
    for (const { qty, e } of groups.values()) {
      lines.push({
        category: "CAMERA",
        description: `${e.placement === "OUTDOOR" ? "Outdoor" : e.placement === "INDOOR" ? "Indoor" : ""} ${e.cameraType ? e.cameraType.toLowerCase() : "IP"} camera`.trim().replace(/^./, (c) => c.toUpperCase()),
        specification: [e.resolution, e.nightVision ? "night vision" : "", e.poe ? "PoE" : "", e.placement === "OUTDOOR" ? "weatherproof" : ""].filter(Boolean).join(", "),
        quantity: qty,
        unit: "pc",
        basis: "Proposed equipment recorded in the inspection",
        source: "TECHNICIAN_DATA",
      });
    }
  } else if (calc.cameras.basis > 0) {
    const outdoor = calc.cameras.byArea.filter((a) => a.areaType === "OUTDOOR").reduce((s, a) => s + a.planned, 0);
    const indoor = calc.cameras.basis - outdoor;
    if (indoor > 0) lines.push({ category: "CAMERA", description: "Indoor IP camera (model to be selected)", specification: "PoE", quantity: indoor, unit: "pc", basis: `Design camera count (${calc.cameras.basisSource.toLowerCase()}) minus outdoor`, source: "CALCULATED" });
    if (outdoor > 0) lines.push({ category: "CAMERA", description: "Outdoor IP camera (model to be selected)", specification: "PoE, weatherproof, night vision", quantity: outdoor, unit: "pc", basis: "Planned cameras in outdoor areas", source: "TECHNICIAN_DATA" });
  }
  if (calc.recorder.channels) lines.push({ category: "RECORDER", description: `Network video recorder, ${calc.recorder.channels}-channel`, specification: `${calc.recorder.requiredChannels} channels required`, quantity: 1, unit: "unit", basis: calc.recorder.formula, source: "CALCULATED" });
  if (calc.storage.selected) lines.push({ category: "STORAGE", description: `Surveillance hard drive ${calc.storage.selected.hddTb} TB`, specification: `${calc.storage.raid === "NONE" ? "no RAID" : calc.storage.raid}; usable ${calc.storage.selected.usableTb} TB for ${calc.storage.requiredTb} TB required`, quantity: calc.storage.selected.drives, unit: "pc", basis: calc.storage.formula, source: "CALCULATED" });
  if (calc.network.switchPorts) lines.push({ category: "NETWORK", description: `PoE network switch, ${calc.network.switchPorts}-port`, specification: calc.network.poeBudgetWithHeadroomW !== null ? `PoE budget ≥ ${calc.network.poeBudgetWithHeadroomW} W, gigabit uplink` : "PoE budget: enter camera wattage", quantity: 1, unit: "unit", basis: calc.network.formula, source: "CALCULATED" });
  for (const p of calc.cabling.purchases) {
    if (!p.totalM) continue;
    lines.push({ category: "CABLE", description: insp.cableTypes.find((t) => t.key === p.cableType)?.label ?? (p.cableType || "Cable (type not set)"), specification: p.rollM ? `${p.rolls} × ${p.rollM} m roll` : "per metre", quantity: p.purchaseM, unit: "m", basis: `Measured ${p.totalM} m incl. allowances + waste, rounded to rolls`, source: "TECHNICIAN_DATA" });
  }
  if (calc.cabling.conduitM > 0) lines.push({ category: "CONDUIT", description: "Conduit / raceway", specification: "size per cable count", quantity: Math.ceil(calc.cabling.conduitM), unit: "m", basis: "Cable runs marked as requiring conduit", source: "TECHNICIAN_DATA" });
  if (calc.cabling.copperRuns > 0) lines.push({ category: "CONNECTOR", description: "RJ45 connector", specification: "matching cable category", quantity: calc.cabling.copperRuns * 2, unit: "pc", basis: `2 per copper run × ${calc.cabling.copperRuns} runs`, source: "CALCULATED" });
  if (calc.power.upsRequired && calc.power.totalW > 0) lines.push({ category: "POWER", description: `UPS, at least ${calc.power.recommendedVA} VA`, specification: calc.power.hasBackupTarget ? `${calc.power.backupMinutes} min backup, battery ≥ ${calc.power.batteryWh} Wh (${calc.power.batteryAh} Ah @ ${calc.power.batteryVoltage} V)` : "backup time not recorded", quantity: 1, unit: "unit", basis: calc.power.formula, source: "CALCULATED" });
  return lines;
}

export const VALIDATION_CHECKLIST = [
  { key: "measurements", label: "Measurements and cable runs checked against the inspection (including runs over the copper limit)" },
  { key: "cameras", label: "Camera count, types and positions confirmed" },
  { key: "storage", label: "Recording profile, retention and storage / HDD selection confirmed" },
  { key: "network", label: "Recorder channels, switch ports and PoE budget confirmed" },
  { key: "power", label: "Power and UPS sizing confirmed" },
  { key: "ai", label: "Every AI suggestion reviewed – kept, edited or removed" },
] as const;
