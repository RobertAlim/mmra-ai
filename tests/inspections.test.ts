/** Phase 3 – site inspections: calculations, access rules, saving with conflicts, submission and return. Real PostgreSQL (PGlite). */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { makeUser, setupDb } from "./helpers";

const actor = { type: "USER" as const, id: null, label: "tester@mmra.ph" };
type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, tech: U, tech2: U, supervisor: U, sales: U;

before(async () => {
  delete process.env.R2_ACCOUNT_ID;
  await setupDb();
  owner = await makeUser("owner@mmra.ph", ["OWNER"]);
  tech = await makeUser("tech@mmra.ph", ["TECHNICIAN"]);
  tech2 = await makeUser("tech2@mmra.ph", ["TECHNICIAN"]);
  supervisor = await makeUser("sup@mmra.ph", ["TECHNICAL_SUPERVISOR"]);
  sales = await makeUser("sales@mmra.ph", ["SALES"]);
});
after(async () => {
  const { closeDb } = await import("../src/db");
  await closeDb();
});

test("calc: cable totals keep allowances separate and round purchases up to whole rolls", async () => {
  const { cableSummary, DEFAULT_INSPECTION_SETTINGS, cableRowTotal } = await import("../src/lib/inspections/calc");
  const a1 = randomUUID();
  const doc = {
    areas: [{ id: a1, name: "Lobby", building: "Main", floor: "1F", areaType: "INDOOR" as const, lengthM: 10, widthM: 8, heightM: 3, plannedCameras: 2, description: "", observations: "", measurementSource: "TECHNICIAN_MEASURED" as const }],
    cables: [
      { id: randomUUID(), cameraLabel: "C1", areaId: a1, startPoint: "C1", destination: "NVR", cableType: "CAT6", measuredM: 40, verticalM: 3, serviceLoopM: 2, additionalM: 0, conduitRequired: true, source: "TECHNICIAN_MEASURED" as const, notes: "" },
      { id: randomUUID(), cameraLabel: "C2", areaId: a1, startPoint: "C2", destination: "NVR", cableType: "CAT6", measuredM: 250, verticalM: 3, serviceLoopM: 2, additionalM: 5, conduitRequired: false, source: "TECHNICIAN_MEASURED" as const, notes: "" },
      { id: randomUUID(), cameraLabel: "C3", areaId: null, startPoint: "", destination: "", cableType: "FIBER", measuredM: 120, verticalM: null, serviceLoopM: null, additionalM: null, conduitRequired: false, source: "" as const, notes: "" },
    ],
  };
  assert.equal(cableRowTotal(doc.cables[0]), 45);
  const s = cableSummary(doc, DEFAULT_INSPECTION_SETTINGS);
  assert.equal(s.measuredM, 410);
  assert.equal(s.allowancesM, 15);
  assert.equal(s.totalM, 425);
  assert.equal(s.conduitM, 45);
  const cat6 = s.purchases.find((p) => p.cableType === "CAT6")!;
  assert.equal(cat6.totalM, 305);
  assert.equal(cat6.withWasteM, 335.5); // +10%
  assert.equal(cat6.rolls, 2);
  assert.equal(cat6.purchaseM, 610);
  const fiber = s.purchases.find((p) => p.cableType === "FIBER")!;
  assert.equal(fiber.rolls, null);
  assert.equal(fiber.purchaseM, 132);
  assert.equal(s.byArea.find((g) => g.label === "Lobby")!.totalM, 305);
  assert.equal(s.byBuilding.find((g) => g.label === "Main")!.rows, 2);
});

test("calc: storage and power follow the shown formulas and report missing inputs", async () => {
  const { storageRequirement, powerSummary, DEFAULT_INSPECTION_SETTINGS } = await import("../src/lib/inspections/calc");
  const base = { id: randomUUID(), label: "Main", cameras: 10, resolution: "4MP", codec: "H.265" as const, bitrateKbps: 4096, fps: 15, activityPct: null, hoursPerDay: null, retentionDays: 30 };
  const cont = storageRequirement({ ...base, mode: "CONTINUOUS" });
  // 4096 kbps = 512,000 B/s → 44.2368 GB/day per camera
  assert.equal(cont.perCameraGbPerDay, 44.24);
  assert.equal(cont.totalTb, 13.271);
  assert.equal(cont.bandwidthMbps, 40.96);
  const motion = storageRequirement({ ...base, mode: "MOTION", activityPct: 25 });
  assert.equal(motion.totalTb, 3.318);
  const missing = storageRequirement({ ...base, bitrateKbps: null, mode: "SCHEDULED" });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ["bitrate (kbps)", "recording hours per day"]);

  const p = powerSummary({ items: [{ id: "1", device: "Camera", quantity: 10, watts: 6 }, { id: "2", device: "NVR", quantity: 1, watts: 40 }], backupMinutes: 120, upsRequired: true, electricalSupply: "", outletAvailability: "", distributionNotes: "", powerFactor: null, batteryVoltage: null }, DEFAULT_INSPECTION_SETTINGS);
  assert.equal(p.totalW, 100);
  assert.equal(p.totalVA, 142.86);
  assert.equal(p.recommendedVA, 179);
  assert.equal(p.loadWh, 200);
  assert.equal(p.batteryWh, 235.29);
  assert.equal(p.batteryAh, 19.61);
});

async function makeProject(techId: string | null) {
  const { createProject } = await import("../src/lib/projects");
  return createProject({ name: `Site ${randomUUID().slice(0, 6)}`, clientName: "XYZ Warehouse", location: "Taguig", assignedTechnicianId: techId }, actor);
}

function fullDoc(header: Record<string, unknown> = {}) {
  const area = randomUUID();
  const drawing = randomUUID();
  return {
    header: { inspectionType: "PHYSICAL", inspectionDate: "2026-12-03", category: "NEW_INSTALLATION", notes: "", internetAvailable: true, internetNotes: "Fiber 100 Mbps", equipmentLocation: "Server room", ...header },
    areas: [{ id: area, name: "Warehouse floor", building: "Bldg A", floor: "GF", areaType: "INDOOR", lengthM: 40, widthM: 25, heightM: 8, plannedCameras: 2, description: "", observations: "High ceiling", measurementSource: "TECHNICIAN_MEASURED" }],
    drawings: [
      {
        id: drawing,
        kind: "FLOORPLAN",
        title: "GF plan",
        areaId: area,
        width: 1000,
        height: 700,
        pxPerMeter: 20,
        shapes: [
          { id: "s1", type: "room", points: [50, 50, 850, 550], label: "Warehouse" },
          { id: "s2", type: "camera", points: [60, 60], label: "C1", cameraType: "BULLET", rotation: 45, fov: 90 },
          { id: "s3", type: "camera", points: [840, 60], label: "C2", cameraType: "BULLET", rotation: 135, fov: 90 },
        ],
      },
    ],
    cables: [
      { id: randomUUID(), cameraLabel: "C1", areaId: area, startPoint: "C1", destination: "Rack", cableType: "CAT6", measuredM: 35, verticalM: 8, serviceLoopM: 2, additionalM: 0, conduitRequired: true, source: "TECHNICIAN_MEASURED", notes: "" },
      { id: randomUUID(), cameraLabel: "C2", areaId: area, startPoint: "C2", destination: "Rack", cableType: "CAT6", measuredM: 60, verticalM: 8, serviceLoopM: 2, additionalM: 0, conduitRequired: true, source: "TECHNICIAN_MEASURED", notes: "" },
    ],
    equipment: [{ id: randomUUID(), status: "PROPOSED", category: "CAMERA", cameraType: "BULLET", resolution: "4MP", placement: "INDOOR", nightVision: true, poe: true, quantity: 2, location: "Warehouse", condition: "", notes: "" }],
    storage: [{ id: randomUUID(), label: "All", cameras: 2, resolution: "4MP", codec: "H.265", bitrateKbps: 2048, fps: 15, mode: "CONTINUOUS", activityPct: null, hoursPerDay: null, retentionDays: 30 }],
    power: { items: [{ id: "p1", device: "Camera", quantity: 2, watts: 6 }], backupMinutes: 60, upsRequired: true },
  };
}

test("inspections: creation moves the project to Site Inspection; technicians only see their own", async () => {
  const { createInspection, listInspections, getInspectionFor, InspectionError } = await import("../src/lib/inspections/service");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const p = await makeProject(tech.id);
  await assert.rejects(createInspection(tech2, { projectId: p.id }), /assigned to you/);
  await assert.rejects(createInspection(sales, { projectId: p.id }), /assigned to you/);
  const ins = await createInspection(tech, { projectId: p.id, inspectionDate: "2026-12-03" });
  assert.match(ins.code, /^INS-\d{4}-0001$/);
  assert.equal(ins.status, "DRAFT");
  assert.equal(ins.assignedTechnicianId, tech.id);
  const proj = await db.query.projects.findFirst({ where: eq(S.projects.id, p.id) });
  assert.equal(proj!.status, "SITE_INSPECTION");

  assert.equal((await listInspections(tech)).length, 1);
  assert.equal((await listInspections(tech2)).length, 0);
  assert.equal((await listInspections(supervisor)).length, 1);
  await assert.rejects(getInspectionFor(tech2, ins.id), (e: unknown) => e instanceof InspectionError && e.status === 404);
  await assert.rejects(getInspectionFor(sales, ins.id), /not found/);
});

test("inspections: save is versioned; conflicts never overwrite silently; force is audited", async () => {
  const { createInspection, saveDocument, loadDocument } = await import("../src/lib/inspections/service");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq, and } = await import("drizzle-orm");
  const p = await makeProject(tech.id);
  const ins = await createInspection(owner, { projectId: p.id });
  assert.equal(ins.assignedTechnicianId, tech.id); // defaults to the project technician
  const doc = fullDoc();
  const r1 = await saveDocument(tech, ins.id, { document: doc, baseVersion: 1 });
  assert.ok(r1.ok);
  assert.equal(r1.version, 2);
  assert.equal(r1.status, "IN_PROGRESS");
  const loaded = await loadDocument(ins.id);
  assert.equal(loaded.areas[0].name, "Warehouse floor");
  assert.equal(loaded.cables.length, 2);
  assert.equal(loaded.drawings[0].shapes.length, 3);
  const cams = await db.select().from(S.cameraLocations).where(eq(S.cameraLocations.inspectionId, ins.id));
  assert.equal(cams.length, 2);

  // Owner edits from another device (based on v2) → v3
  const ownerDoc = structuredClone(loaded);
  ownerDoc.areas[0].observations = "Owner note";
  const r2 = await saveDocument(owner, ins.id, { document: ownerDoc, baseVersion: 2 });
  assert.ok(r2.ok && r2.version === 3);

  // Technician (offline, still on v2) syncs: conflict, server copy returned
  const techDoc = structuredClone(loaded);
  techDoc.cables.pop();
  const r3 = await saveDocument(tech, ins.id, { document: techDoc, baseVersion: 2 });
  assert.equal(r3.ok, false);
  if (!r3.ok) {
    assert.equal(r3.serverVersion, 3);
    assert.equal(r3.serverDocument.areas[0].observations, "Owner note");
    assert.equal(r3.serverDocument.cables.length, 2);
  }
  // Keep mine → force; removed rows are deleted and the overwrite is recorded
  const r4 = await saveDocument(tech, ins.id, { document: techDoc, baseVersion: 2, force: true });
  assert.ok(r4.ok && r4.version === 4);
  assert.equal((await loadDocument(ins.id)).cables.length, 1);
  const notes = await db.select().from(S.inspectionNotes).where(and(eq(S.inspectionNotes.inspectionId, ins.id), eq(S.inspectionNotes.type, "CONFLICT")));
  assert.equal(notes.length, 1);
  const audits = await db.select().from(S.auditLogs).where(eq(S.auditLogs.action, "inspection.force_save"));
  assert.equal(audits.length, 1);

  // Validation errors are rejected; ids from another inspection cannot be hijacked
  await assert.rejects(saveDocument(tech, ins.id, { document: { ...techDoc, areas: [{ ...techDoc.areas[0], lengthM: -1 }] }, baseVersion: 4 }), /Invalid inspection data/);
  const other = await createInspection(owner, { projectId: (await makeProject(tech.id)).id });
  const stolen = { ...fullDoc(), areas: [{ ...techDoc.areas[0], name: "HIJACK" }] };
  await saveDocument(tech, other.id, { document: stolen, baseVersion: 1 });
  assert.equal((await loadDocument(ins.id)).areas[0].name, "Warehouse floor");
});

test("inspections: submission requires complete technician measurements; locks editing; return reopens", async () => {
  const { createInspection, saveDocument, submitInspection, returnForRevision, getInspectionFor } = await import("../src/lib/inspections/service");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const p = await makeProject(tech.id);
  const ins = await createInspection(tech, { projectId: p.id });
  const doc = fullDoc();
  doc.cables[1].measuredM = null as unknown as number;
  await saveDocument(tech, ins.id, { document: doc, baseVersion: 1 });
  await assert.rejects(submitInspection(tech, ins.id), /measured cable length is missing/);
  doc.cables[1].measuredM = 60;
  const saved = await saveDocument(tech, ins.id, { document: doc, baseVersion: 2 });
  assert.ok(saved.ok);
  await assert.rejects(submitInspection(tech2, ins.id), /not found/);
  const sub = await submitInspection(tech, ins.id);
  assert.equal(sub.status, "SUBMITTED");
  const snaps = await db.select().from(S.inspectionSubmissions).where(eq(S.inspectionSubmissions.inspectionId, ins.id));
  assert.equal(snaps.length, 1);
  assert.equal(JSON.parse(snaps[0].snapshot).cables.length, 2);

  await assert.rejects(saveDocument(tech, ins.id, { document: doc, baseVersion: 3 }), /locked/);
  await assert.rejects(returnForRevision(tech, ins.id, "Please re-measure"), /Only technical reviewers/);
  await assert.rejects(returnForRevision(supervisor, ins.id, ""), /Explain/);
  const ret = await returnForRevision(supervisor, ins.id, "Re-measure cable C2 – route via ceiling");
  assert.equal(ret.status, "RETURNED_FOR_REVISION");
  const { access } = await getInspectionFor(tech, ins.id);
  assert.equal(access.canEdit, true);
  const notif = await db.select().from(S.notifications).where(eq(S.notifications.userId, tech.id));
  assert.ok(notif.some((n) => n.title.includes("returned")));
  // Nothing in Phase 3 can mark an inspection validated
  const row = await db.query.siteInspections.findFirst({ where: eq(S.siteInspections.id, ins.id) });
  assert.notEqual(row!.status, "VALIDATED");
});

test("inspections: uploads refuse unsafe files and report missing storage configuration", async () => {
  const { createInspection, requestUpload } = await import("../src/lib/inspections/service");
  const p = await makeProject(tech.id);
  const ins = await createInspection(tech, { projectId: p.id });
  await assert.rejects(requestUpload(tech, ins.id, { kind: "image", fileName: "x.exe", contentType: "application/x-msdownload", size: 10 }), /not allowed/);
  await assert.rejects(requestUpload(tech, ins.id, { kind: "image", fileName: "big.jpg", contentType: "image/jpeg", size: 26 * 1024 * 1024 }), /too large/);
  await assert.rejects(requestUpload(tech, ins.id, { kind: "image", fileName: "a.jpg", contentType: "image/jpeg", size: 1000 }), /not configured/);
  await assert.rejects(requestUpload(tech2, ins.id, { kind: "image", fileName: "a.jpg", contentType: "image/jpeg", size: 1000 }), /not found/);
});
