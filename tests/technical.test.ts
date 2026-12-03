/** Phase 4 – technical calculations, Technical Agent analysis via the task queue, BOM editing and human validation. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { makeUser, setupDb, stubOpenAI } from "./helpers";

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, tech: U, supervisor: U, sales: U;
let restore: (() => void) | null = null;
let aiReply = "";

before(async () => {
  delete process.env.R2_ACCOUNT_ID;
  Object.assign(process.env, { AI_PROVIDER: "openai" });
  delete process.env.OPENAI_API_KEY;
  await setupDb();
  const { ensureDefaultAgents } = await import("../src/lib/agents/registry");
  await ensureDefaultAgents();
  owner = await makeUser("owner@mmra.ph", ["OWNER"]);
  tech = await makeUser("tech@mmra.ph", ["TECHNICIAN"]);
  supervisor = await makeUser("sup@mmra.ph", ["TECHNICAL_SUPERVISOR"]);
  sales = await makeUser("sales@mmra.ph", ["SALES"]);
  restore = stubOpenAI(() => aiReply);
});
after(async () => {
  restore?.();
  const { closeDb } = await import("../src/db");
  await closeDb();
});

function doc() {
  const lobby = randomUUID();
  const yard = randomUUID();
  return {
    header: { inspectionType: "PHYSICAL", inspectionDate: "2026-12-03", category: "NEW_INSTALLATION", notes: "", internetAvailable: true, internetNotes: "", equipmentLocation: "Office" },
    areas: [
      { id: lobby, name: "Lobby", building: "Main", floor: "1F", areaType: "INDOOR", lengthM: 12, widthM: 8, heightM: 3, plannedCameras: 6, description: "", observations: "", measurementSource: "TECHNICIAN_MEASURED" },
      { id: yard, name: "Yard", building: "Main", floor: "GF", areaType: "OUTDOOR", lengthM: 30, widthM: 20, heightM: 7, plannedCameras: 4, description: "", observations: "", measurementSource: "TECHNICIAN_MEASURED" },
    ],
    drawings: [],
    cables: [
      { id: randomUUID(), cameraLabel: "C1", areaId: lobby, startPoint: "", destination: "Rack", cableType: "CAT6", measuredM: 40, verticalM: 3, serviceLoopM: 2, additionalM: 0, conduitRequired: true, source: "TECHNICIAN_MEASURED", notes: "" },
      { id: randomUUID(), cameraLabel: "C7", areaId: yard, startPoint: "", destination: "Rack", cableType: "CAT6_OUTDOOR", measuredM: 95, verticalM: 7, serviceLoopM: 2, additionalM: 0, conduitRequired: true, source: "TECHNICIAN_MEASURED", notes: "" },
    ],
    equipment: [],
    storage: [{ id: randomUUID(), label: "All", cameras: 10, resolution: "4MP", codec: "H.265", bitrateKbps: 2048, fps: 15, mode: "CONTINUOUS", activityPct: null, hoursPerDay: null, retentionDays: 30 }],
    power: { items: [{ id: "p1", device: "PoE camera", quantity: 10, watts: 6 }, { id: "p2", device: "NVR", quantity: 1, watts: 40 }], backupMinutes: 60, upsRequired: true },
  };
}

test("calc: recorder, storage options, ports and long copper runs", async () => {
  const { technicalCalculations, calculatedBom, hddOption, DEFAULT_TECHNICAL_SETTINGS, DEFAULT_DESIGN_INPUTS } = await import("../src/lib/technical/calc");
  const { DEFAULT_INSPECTION_SETTINGS } = await import("../src/lib/inspections/calc");
  const { InspectionDocumentSchema } = await import("../src/lib/inspections/model");
  const d = InspectionDocumentSchema.parse(doc());
  const c = technicalCalculations(d, { ...DEFAULT_DESIGN_INPUTS, expandable: true, poeWattsPerCamera: 6 }, DEFAULT_INSPECTION_SETTINGS, DEFAULT_TECHNICAL_SETTINGS);
  assert.equal(c.cameras.basis, 10);
  assert.equal(c.recorder.requiredChannels, 12); // 10 × 1.2
  assert.equal(c.recorder.channels, 16);
  assert.equal(c.storage.rawTb, 6.636); // 2048 kbps × 10 cams × 30 days
  assert.equal(c.storage.requiredTb, 7.3); // +10%
  assert.deepEqual(c.storage.selected, { hddTb: 8, drives: 1, usableTb: 8 });
  assert.deepEqual(hddOption(7.3, 4, "RAID5"), { hddTb: 4, drives: 3, usableTb: 8 });
  assert.deepEqual(hddOption(7.3, 4, "RAID1"), { hddTb: 4, drives: 4, usableTb: 8 });
  assert.equal(c.network.portsNeeded, 11);
  assert.equal(c.network.switchPorts, 16);
  assert.equal(c.network.poeBudgetW, 60);
  assert.equal(c.network.poeBudgetWithHeadroomW, 75);
  assert.equal(c.cabling.longRuns.length, 1);
  assert.ok(c.checks.some((x) => x.message.includes("C7") && x.message.includes("exceeds 90 m")));
  assert.ok(c.checks.some((x) => x.message.includes("Yard") && x.message.includes("lifting")));
  const bom = calculatedBom(d, c, DEFAULT_INSPECTION_SETTINGS);
  const byCat = (k: string) => bom.filter((l) => l.category === k);
  assert.equal(byCat("CAMERA").reduce((s, l) => s + l.quantity, 0), 10);
  assert.equal(byCat("CAMERA").find((l) => l.description.startsWith("Outdoor"))!.quantity, 4);
  assert.equal(byCat("RECORDER")[0].description, "Network video recorder, 16-channel");
  assert.equal(byCat("STORAGE")[0].quantity, 1);
  assert.equal(byCat("CONNECTOR")[0].quantity, 4);
  assert.equal(byCat("POWER").length, 1);
  assert.ok(bom.every((l) => !("price" in l)));
});

async function submitted() {
  const { createProject } = await import("../src/lib/projects");
  const svc = await import("../src/lib/inspections/service");
  const p = await createProject({ name: `Site ${randomUUID().slice(0, 5)}`, clientName: "Client", assignedTechnicianId: tech.id, requirements: { expandable: true } }, { type: "USER", id: null, label: "t" });
  const ins = await svc.createInspection(tech, { projectId: p.id });
  const r = await svc.saveDocument(tech, ins.id, { document: doc(), baseVersion: 1 });
  assert.ok(r.ok);
  await svc.submitInspection(tech, ins.id);
  return { p, ins };
}

test("analysis without AI: queued on submit, produced from calculations only, labelled unavailable", async () => {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { processTaskQueue } = await import("../src/lib/agents/tasks");
  await import("../src/lib/technical/service");
  const { p, ins } = await submitted();
  const tasks = await db.select().from(S.agentTasks).where(eq(S.agentTasks.type, "TECHNICAL_ANALYSIS"));
  assert.equal(tasks.filter((t) => t.status === "QUEUED").length, 1);
  const done = await processTaskQueue(5);
  assert.equal(done[0].status, "SUCCEEDED");
  const report = await db.query.technicalReports.findFirst({ where: eq(S.technicalReports.inspectionId, ins.id) });
  assert.equal(report!.status, "FOR_VALIDATION");
  assert.equal(report!.aiStatus, "UNAVAILABLE");
  assert.match(report!.summary, /Design basis: 10 camera/);
  const items = await db.select().from(S.technicalBomItems).where(eq(S.technicalBomItems.reportId, report!.id));
  assert.ok(items.length >= 6);
  assert.ok(items.every((i) => i.source !== "AI_SUGGESTION"));
  assert.equal((await db.query.siteInspections.findFirst({ where: eq(S.siteInspections.id, ins.id) }))!.status, "FOR_TECHNICAL_VALIDATION");
  assert.equal((await db.query.projects.findFirst({ where: eq(S.projects.id, p.id) }))!.status, "TECHNICAL_DESIGN");
  assert.equal((await processTaskQueue(5)).length, 0);
});

test("analysis with AI: draft is checked against the inspection; calculated categories cannot be overridden", async () => {
  process.env.OPENAI_API_KEY = "test";
  try {
    const { db } = await import("../src/db");
    const S = await import("../src/db/schema");
    const { eq } = await import("drizzle-orm");
    const { runAnalysisNow, getReportFor } = await import("../src/lib/technical/service");
    const { ins } = await submitted();
    aiReply = JSON.stringify({
      summary: "10-camera IP system; yard run C7 needs fiber or an extender.",
      areaFindings: [
        { area: "lobby", observations: ["Entrance faces street"], cameraRecommendations: [{ label: "C1", cameraType: "dome", resolution: "4MP", mounting: "ceiling", purpose: "entrance", basis: "Lobby, 6 planned" }] },
        { area: "Parking Basement", observations: ["invented area"] },
      ],
      photoObservations: [{ photo: 3, observation: "made up" }],
      recommendations: ["Use fiber for C7"],
      risks: [{ severity: "HIGH", description: "C7 copper run over 100 m", mitigation: "fiber" }],
      missingInformation: ["Camera datasheet PoE wattage"],
      bomSuggestions: [
        { category: "Mounting", description: "Wall mount bracket", specification: "for bullet cameras", quantity: 4, unit: "pc", basis: "4 outdoor cameras in Yard" },
        { category: "CAMERA", description: "Extra camera", quantity: 2, unit: "pc", basis: "AI wants more" },
      ],
    });
    await assert.rejects(runAnalysisNow(tech, ins.id), /Only technical reviewers/);
    const report = await runAnalysisNow(supervisor, ins.id);
    assert.equal(report.aiStatus, "COMPLETED");
    const view = await getReportFor(supervisor, report.id);
    assert.deepEqual(view.analysis.areaFindings!.map((a) => a.area), ["Lobby"]);
    assert.equal(view.analysis.photoObservations!.length, 0);
    assert.equal(view.analysis.discarded!.length, 3);
    const ai = view.items.filter((i) => i.source === "AI_SUGGESTION");
    assert.equal(ai.length, 1);
    assert.equal(ai[0].category, "MOUNTING");
    assert.equal(view.items.filter((i) => i.category === "CAMERA").reduce((s, i) => s + i.quantity, 0), 10);
    const usage = await db.select().from(S.agentUsageLogs).where(eq(S.agentUsageLogs.purpose, "technical_analysis"));
    assert.equal(usage.length, 1);
    await assert.rejects(getReportFor(tech, report.id), /Not found/);
    await assert.rejects(getReportFor(sales, report.id), /Not found/);
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

test("validation: human only, checklist required, BOM frozen, inspection validated; return supersedes", async () => {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const t = await import("../src/lib/technical/service");
  const { ins, p } = await submitted();
  const report = await t.runAnalysisNow(supervisor, ins.id);
  let view = await t.getReportFor(supervisor, report.id);

  // Design inputs: RAID5 with 4 TB drives regenerates the storage line
  await t.updateDesignInputs(supervisor, report.id, { ...view.inputs, raid: "RAID5", hddSizeTB: 4, poeWattsPerCamera: 6.5 }, view.report.version);
  view = await t.getReportFor(supervisor, report.id);
  const hdd = view.items.find((i) => i.category === "STORAGE")!;
  assert.equal(hdd.quantity, 3);
  assert.match(hdd.description, /4 TB/);
  await assert.rejects(t.updateDesignInputs(supervisor, report.id, { ...view.inputs, hddSizeTB: 3 }, view.report.version), /configured drive sizes/);

  // Supervisor edits a line and adds one
  const items = view.items.map((i) => ({ id: i.id, category: i.category, description: i.description, specification: i.specification, quantity: i.quantity, unit: i.unit, basis: i.basis, source: i.source as "CALCULATED" }));
  const conn = items.find((i) => i.category === "CONNECTOR")!;
  conn.quantity = 6;
  items.push({ id: undefined as never, category: "ACCESSORY", description: "Junction box", specification: "IP66", quantity: 4, unit: "pc", basis: "Yard cameras", source: "CALCULATED" });
  await assert.rejects(t.saveBom(supervisor, report.id, items, "", view.report.version - 1), /Someone else changed/);
  await t.saveBom(supervisor, report.id, items, "Checked on site photos", view.report.version);
  view = await t.getReportFor(supervisor, report.id);
  assert.equal(view.items.find((i) => i.category === "CONNECTOR")!.edited, true);
  assert.equal(view.items.find((i) => i.description === "Junction box")!.source, "SUPERVISOR");
  // Edited lines survive recalculation
  await t.updateDesignInputs(supervisor, report.id, { ...view.inputs, uplinkPorts: 2 }, view.report.version);
  view = await t.getReportFor(supervisor, report.id);
  assert.equal(view.items.find((i) => i.category === "CONNECTOR")!.quantity, 6);

  const all = Object.fromEntries(t.VALIDATION_CHECKLIST.map((c) => [c.key, true]));
  await assert.rejects(t.validateReport(tech, report.id, { checklist: all, notes: "", baseVersion: view.report.version }), /Only technical reviewers/);
  await assert.rejects(t.validateReport(supervisor, report.id, { checklist: { ...all, ai: false }, notes: "", baseVersion: view.report.version }), /Complete the checklist/);
  await t.validateReport(supervisor, report.id, { checklist: all, notes: "OK", baseVersion: view.report.version });
  view = await t.getReportFor(supervisor, report.id);
  assert.equal(view.report.status, "VALIDATED");
  assert.equal(view.canEdit, false);
  assert.equal(JSON.parse(view.validations[0].bomSnapshot).length, view.items.length);
  assert.equal((await db.query.siteInspections.findFirst({ where: eq(S.siteInspections.id, ins.id) }))!.status, "VALIDATED");
  await assert.rejects(t.saveBom(supervisor, report.id, items, "", view.report.version), /cannot be changed/);
  const msgs = await db.select().from(S.agentMessages).where(eq(S.agentMessages.projectId, p.id));
  assert.ok(msgs.some((m) => m.toAgentKey === "cctv.quotation" && m.kind === "HANDOFF"));
  const notes = await db.select().from(S.notifications).where(eq(S.notifications.roleKey, "OWNER"));
  assert.ok(notes.some((n) => n.title.startsWith("Validated BOM ready")));

  // Return path: a fresh report is superseded and the inspection reopens for the technician
  const second = await submitted();
  const r2 = await t.runAnalysisNow(owner, second.ins.id);
  await t.returnReportToTechnician(supervisor, r2.id, "Re-measure the yard run", r2.version);
  assert.equal((await db.query.technicalReports.findFirst({ where: eq(S.technicalReports.id, r2.id) }))!.status, "SUPERSEDED");
  assert.equal((await db.query.siteInspections.findFirst({ where: eq(S.siteInspections.id, second.ins.id) }))!.status, "RETURNED_FOR_REVISION");
  await assert.rejects(t.runAnalysisNow(supervisor, second.ins.id), /Only submitted inspections/);
});
