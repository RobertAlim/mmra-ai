/**
 * Site inspection document model – shared by the browser editor (offline) and the server.
 * Client-safe: depends only on zod.
 *
 * Rule: every measurement, wattage and bitrate is entered by a person. Nothing here invents values;
 * empty numeric fields stay null and are reported by the completeness check.
 */
import { z } from "zod";

export const INSPECTION_STATUSES = [
  { key: "DRAFT", label: "Draft", tone: "mute" },
  { key: "IN_PROGRESS", label: "In progress", tone: "warn" },
  { key: "SUBMITTED", label: "Submitted", tone: "" },
  { key: "AI_ANALYSIS", label: "AI analysis", tone: "" },
  { key: "FOR_TECHNICAL_VALIDATION", label: "For technical validation", tone: "warn" },
  { key: "RETURNED_FOR_REVISION", label: "Returned for revision", tone: "bad" },
  { key: "VALIDATED", label: "Validated", tone: "ok" },
] as const;
export type InspectionStatus = (typeof INSPECTION_STATUSES)[number]["key"];
export const INSPECTION_STATUS = Object.fromEntries(INSPECTION_STATUSES.map((s) => [s.key, s])) as Record<string, (typeof INSPECTION_STATUSES)[number]>;
/** Statuses in which the technician may edit the document. */
export const EDITABLE_STATUSES: InspectionStatus[] = ["DRAFT", "IN_PROGRESS", "RETURNED_FOR_REVISION"];
/** Statuses a validator may return for revision from. */
export const RETURNABLE_STATUSES: InspectionStatus[] = ["SUBMITTED", "AI_ANALYSIS", "FOR_TECHNICAL_VALIDATION"];

export const INSPECTION_CATEGORIES = [
  { key: "NEW_INSTALLATION", label: "New installation" },
  { key: "EXPANSION", label: "Expansion / additional cameras" },
  { key: "UPGRADE", label: "Upgrade / replacement" },
  { key: "REPAIR", label: "Repair / troubleshooting" },
  { key: "RELOCATION", label: "Relocation" },
] as const;

export const MEASUREMENT_SOURCES = [
  { key: "TECHNICIAN_MEASURED", label: "Measured on site by technician" },
  { key: "FROM_DRAWING", label: "Taken from building drawing" },
  { key: "CLIENT_PROVIDED", label: "Provided by client" },
  { key: "REMOTE_REPORTED", label: "Reported remotely (photos / video call)" },
] as const;

export const EQUIPMENT_CATEGORIES = ["CAMERA", "NVR_DVR", "SWITCH", "UPS", "MONITOR", "CABINET", "HDD", "OTHER"] as const;
export const CAMERA_TYPES = ["BULLET", "DOME", "TURRET", "PTZ", "FISHEYE", "OTHER"] as const;
export const SHAPE_TYPES = ["room", "wall", "polygon", "cable", "dimension", "camera", "nvr", "switch", "outlet", "label", "arrow", "rect", "ellipse", "freehand"] as const;
export type ShapeType = (typeof SHAPE_TYPES)[number];
export const SYMBOL_TYPES: ShapeType[] = ["camera", "nvr", "switch", "outlet"];

const str = (max = 2000) => z.string().max(max).default("");
const num = z.number().finite().nullable().default(null);
const nonNeg = z.number().finite().min(0).nullable().default(null);
const triBool = z.boolean().nullable().default(null);
const uuidLike = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Invalid id");

export const ShapeSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.enum(SHAPE_TYPES),
  /** Flat list of coordinates [x1, y1, x2, y2, …] in drawing pixels. */
  points: z.array(z.number().finite()).max(4000),
  label: str(200),
  text: str(1000),
  color: z.string().max(20).default(""),
  rotation: z.number().finite().default(0),
  /** Camera field of view in degrees (camera symbols only). */
  fov: z.number().finite().min(0).max(360).nullable().default(null),
  cameraType: z.string().max(30).default(""),
  cableType: z.string().max(40).default(""),
  /** Technician-entered length in metres (dimension lines / cable routes). Scaled lengths are display-only. */
  measuredM: nonNeg,
});
export type Shape = z.infer<typeof ShapeSchema>;

export const AreaSchema = z.object({
  id: uuidLike,
  name: str(200),
  building: str(200),
  floor: str(100),
  areaType: z.enum(["INDOOR", "OUTDOOR"]).default("INDOOR"),
  lengthM: nonNeg,
  widthM: nonNeg,
  heightM: nonNeg,
  plannedCameras: z.number().int().min(0).max(500).nullable().default(null),
  description: str(),
  observations: str(),
  measurementSource: z.enum(["", "TECHNICIAN_MEASURED", "FROM_DRAWING", "CLIENT_PROVIDED", "REMOTE_REPORTED"]).default(""),
});
export type Area = z.infer<typeof AreaSchema>;

export const DrawingSchema = z.object({
  id: uuidLike,
  kind: z.enum(["FLOORPLAN", "ANNOTATION"]).default("FLOORPLAN"),
  title: str(200),
  areaId: uuidLike.nullable().default(null),
  backgroundAttachmentId: uuidLike.nullable().default(null),
  width: z.number().int().min(100).max(8000).default(1000),
  height: z.number().int().min(100).max(8000).default(700),
  pxPerMeter: z.number().finite().positive().nullable().default(null),
  shapes: z.array(ShapeSchema).max(2000).default([]),
});
export type Drawing = z.infer<typeof DrawingSchema>;

export const CableSchema = z.object({
  id: uuidLike,
  cameraLabel: str(100),
  areaId: uuidLike.nullable().default(null),
  startPoint: str(200),
  destination: str(200),
  cableType: str(40),
  measuredM: nonNeg,
  verticalM: nonNeg,
  serviceLoopM: nonNeg,
  additionalM: nonNeg,
  conduitRequired: z.boolean().default(false),
  source: z.enum(["", "TECHNICIAN_MEASURED", "FROM_DRAWING", "CLIENT_PROVIDED", "REMOTE_REPORTED"]).default(""),
  notes: str(),
});
export type Cable = z.infer<typeof CableSchema>;

export const EquipmentSchema = z.object({
  id: uuidLike,
  status: z.enum(["EXISTING", "PROPOSED"]).default("PROPOSED"),
  category: z.enum(EQUIPMENT_CATEGORIES).default("CAMERA"),
  cameraType: z.string().max(30).default(""),
  resolution: str(40),
  placement: z.enum(["", "INDOOR", "OUTDOOR"]).default(""),
  nightVision: triBool,
  poe: triBool,
  quantity: z.number().int().min(0).max(10000).default(1),
  location: str(200),
  condition: str(200),
  notes: str(),
});
export type Equipment = z.infer<typeof EquipmentSchema>;

export const StorageProfileSchema = z.object({
  id: uuidLike,
  label: str(100),
  cameras: z.number().int().min(0).max(10000).nullable().default(null),
  resolution: str(40),
  codec: z.enum(["", "H.264", "H.265", "H.265+", "MJPEG", "OTHER"]).default(""),
  /** Per-camera bitrate in kbps – from the camera datasheet or recorder settings. */
  bitrateKbps: nonNeg,
  fps: nonNeg,
  mode: z.enum(["CONTINUOUS", "MOTION", "SCHEDULED"]).default("CONTINUOUS"),
  /** Share of the recording hours with motion (MOTION mode), percent. */
  activityPct: z.number().finite().min(0).max(100).nullable().default(null),
  /** Recording hours per day (SCHEDULED mode). */
  hoursPerDay: z.number().finite().min(0).max(24).nullable().default(null),
  retentionDays: nonNeg,
});
export type StorageProfile = z.infer<typeof StorageProfileSchema>;

export const PowerItemSchema = z.object({
  id: z.string().min(1).max(64),
  device: str(200),
  quantity: z.number().int().min(0).max(10000).default(1),
  /** Rated consumption per unit in watts (datasheet). */
  watts: nonNeg,
});
export type PowerItem = z.infer<typeof PowerItemSchema>;

export const PowerSchema = z.object({
  items: z.array(PowerItemSchema).max(200).default([]),
  backupMinutes: z.number().int().min(0).max(100000).nullable().default(null),
  upsRequired: triBool,
  electricalSupply: str(500),
  outletAvailability: str(500),
  distributionNotes: str(),
  powerFactor: z.number().finite().min(0.3).max(1).nullable().default(null),
  batteryVoltage: z.number().finite().positive().max(1000).nullable().default(null),
});
export type Power = z.infer<typeof PowerSchema>;

export const HeaderSchema = z.object({
  inspectionType: z.enum(["PHYSICAL", "REMOTE"]).default("PHYSICAL"),
  inspectionDate: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Use YYYY-MM-DD").default(""),
  category: z.string().max(40).default("NEW_INSTALLATION"),
  notes: str(5000),
  internetAvailable: triBool,
  internetNotes: str(1000),
  equipmentLocation: str(500),
});
export type Header = z.infer<typeof HeaderSchema>;

export const InspectionDocumentSchema = z.object({
  header: HeaderSchema,
  areas: z.array(AreaSchema).max(300).default([]),
  drawings: z.array(DrawingSchema).max(100).default([]),
  cables: z.array(CableSchema).max(2000).default([]),
  equipment: z.array(EquipmentSchema).max(1000).default([]),
  storage: z.array(StorageProfileSchema).max(50).default([]),
  power: PowerSchema,
});
export type InspectionDocument = z.infer<typeof InspectionDocumentSchema>;

export function emptyDocument(header?: Partial<Header>): InspectionDocument {
  return InspectionDocumentSchema.parse({ header: { ...header }, power: {} });
}

export function newId() {
  return globalThis.crypto.randomUUID();
}

/** Small attachment descriptor shared with the browser. */
export interface AttachmentInfo {
  id: string;
  kind: string;
  fileName: string;
  contentType: string;
  size: number;
  caption: string;
  areaId: string | null;
  status: string;
  createdAt: string;
}
