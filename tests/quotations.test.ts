/** Phase 6 – Quotation Agent: validated BOM → matched items → prices → owner approval. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { makeUser, setupDb, stubOpenAI } from "./helpers";

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, tech: U, sup: U, sales: U;
let restore: (() => void) | null = null;
let aiReply = '{"matches": []}';

before(async () => {
  delete process.env.R2_ACCOUNT_ID;
  delete process.env.OPENAI_API_KEY;
  process.env.AI_PROVIDER = "openai";
  await setupDb();
  const { ensureDefaultAgents } = await import("../src/lib/agents/registry");
  await ensureDefaultAgents();
  owner = await makeUser("owner@mmra.ph", ["OWNER"]);
  admin = await makeUser("admin@mmra.ph", ["ADMIN"]);
  tech = await makeUser("tech@mmra.ph", ["TECHNICIAN"]);
  sup = await makeUser("sup@mmra.ph", ["TECHNICAL_SUPERVISOR"]);
  sales = await makeUser("sales@mmra.ph", ["SALES"]);
  restore = stubOpenAI(() => aiReply);
  const { setSetting, getSetting } = await import("../src/lib/settings");
  await setSetting("pricing", { ...(await getSetting("pricing")), vatRatePct: 12, installCostPerCamera: 1500, cableCostPerMeter: 25, mobilizationCost: 3000, minMarginPct: 20, quoteValidityDays: 30 });
  const p = await import("../src/lib/pricing/service");
  const row = (sku: string, category: string, name: string, unit: string, standardCost: number | null, extra: Record<string, unknown> = {}) => ({ sku, name, category, brand: "", specs: "", unit, standardCost, notes: "", active: true, ...extra });
  await p.saveItems(owner, [
    row("CAM-IN4", "CAMERA", "4MP indoor dome", "pc", 2500),
    row("CAM-OUT4", "CAMERA", "4MP outdoor bullet", "pc", 2700),
    row("NVR-16", "RECORDER", "16ch NVR", "unit", 9000),
    row("HDD-8", "STORAGE", "8 TB surveillance HDD", "pc", 9500),
    row("SW-16P", "NETWORK", "16-port PoE switch", "unit", 8000),
    row("CAT6", "CABLE", "UTP Cat6 box", "box", 6000, { packQty: 305, packUnit: "m" }),
    row("COND-20", "ACCESSORY", "PVC conduit 20mm", "pc", 60, { packQty: 3, packUnit: "m" }),
    row("RJ45", "ACCESSORY", "RJ45 connector", "pc", 10),
    row("UPS-1K", "POWER", "1 kVA UPS", "unit", null),
    row("JB-66", "MOUNT", "Junction box IP66", "pc", 150),
  ]);
  for (const [k, v] of [["CAMERA", 30], ["RECORDER", 25], ["STORAGE", 20], ["NETWORK", 25], ["CABLE", 20], ["ACCESSORY", 40], ["MOUNT", 40], ["POWER", 25], ["INSTALLATION", 30]] as const) await p.setMarkup(owner, k, v);
});
after(async () => {
  restore?.();
  const { closeDb } = await import("../src/db");
  await closeDb();
});

test("calc: unit conversion, line pricing and totals", async () => {
  const c = await import("../src/lib/quotations/calc");
  assert.deepEqual(c.convertQuantity(610, "m", { unit: "box", packQty: 305, packUnit: "m" }).quantity, 2);
  assert.equal(c.convertQuantity(611, "m", { unit: "box", packQty: 305, packUnit: "meters" }).quantity, 3);
  assert.equal(c.convertQuantity(4, "pcs", { unit: "pc", packQty: null, packUnit: "" }).quantity, 4);
  assert.equal(c.convertQuantity(1, "unit", { unit: "pc", packQty: null, packUnit: "" }).ok, true);
  assert.equal(c.convertQuantity(50, "m", { unit: "pc", packQty: null, packUnit: "" }).ok, false);
  assert.deepEqual(c.priceLine(2500, 30, 4), { unitPrice: 3250, lineCost: 10000, linePrice: 13000 });
  const t = c.quotationTotals({
    lines: [{ status: "PRICED", lineCost: 10000, linePrice: 13000 }, { status: "MISSING_PRICE", lineCost: null, linePrice: null }],
    cameraCount: 4,
    cableMeters: 100,
    discount: { type: "PCT", value: 10 },
    settings: { vatRatePct: 12, installCostPerCamera: 1000, cableCostPerMeter: 20, mobilizationCost: 2000, minMarginPct: 30, installationMarkupPct: 25 },
  });
  assert.equal(t.installationCost, 8000);
  assert.equal(t.installationPrice, 10000);
  assert.equal(t.grossBeforeDiscount, 23000);
  assert.equal(t.discountAmount, 2300);
  assert.equal(t.subtotal, 20700);
  assert.equal(t.vatAmount, 2484);
  assert.equal(t.total, 23184);
  assert.equal(t.grossProfit, 2700);
  assert.equal(t.marginPct, 13.04);
  assert.ok(t.warnings.some((w) => w.includes("below the minimum")));
});

async function validatedReport() {
  const { createProject } = await import("../src/lib/projects");
  const ins = await import("../src/lib/inspections/service");
  const t = await import("../src/lib/technical/service");
  const area = randomUUID();
  const p = await createProject({ name: `Plant ${randomUUID().slice(0, 4)}`, clientName: "ACME", assignedTechnicianId: tech.id }, { type: "USER", id: null, label: "t" });
  const i = await ins.createInspection(tech, { projectId: p.id });
  await ins.saveDocument(tech, i.id, {
    baseVersion: 1,
    document: {
      header: { inspectionType: "PHYSICAL", inspectionDate: "2026-12-03", category: "NEW_INSTALLATION", internetAvailable: true, equipmentLocation: "Office" },
      areas: [{ id: area, name: "Floor", areaType: "INDOOR", lengthM: 20, widthM: 10, heightM: 3, plannedCameras: 4, measurementSource: "TECHNICIAN_MEASURED" }],
      drawings: [],
      cables: [{ id: randomUUID(), cameraLabel: "C1", areaId: area, cableType: "CAT6", measuredM: 300, verticalM: 10, serviceLoopM: 2, conduitRequired: true, source: "TECHNICIAN_MEASURED" }],
      equipment: [],
      storage: [{ id: randomUUID(), cameras: 4, bitrateKbps: 4096, mode: "CONTINUOUS", retentionDays: 30 }],
      power: { items: [{ id: "p", device: "cams", quantity: 4, watts: 6 }], backupMinutes: 30, upsRequired: true },
    },
  });
  await ins.submitInspection(tech, i.id);
  const r = await t.runAnalysisNow(sup, i.id);
  let view = await t.getReportFor(sup, r.id);
  const items = view.items.map((x) => ({ id: x.id, category: x.category, description: x.description, specification: x.specification, quantity: x.quantity, unit: x.unit, basis: x.basis, source: x.source as "CALCULATED" }));
  items.push({ id: undefined as never, category: "MOUNTING", description: "Junction box IP66 for outdoor runs", specification: "JB-66", quantity: 4, unit: "pc", basis: "supervisor", source: "CALCULATED" });
  await t.saveBom(sup, r.id, items, "", view.report.version);
  view = await t.getReportFor(sup, r.id);
  await t.validateReport(sup, r.id, { checklist: Object.fromEntries(t.VALIDATION_CHECKLIST.map((c) => [c.key, true])), notes: "", baseVersion: view.report.version });
  return { project: p, reportId: r.id };
}

test("draft is queued on validation; missing prices and unmapped lines block submission; nothing is estimated", async () => {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { processTaskQueue } = await import("../src/lib/agents/tasks");
  await import("../src/lib/quotations/service");
  const { project, reportId } = await validatedReport();
  const done = await processTaskQueue(5);
  assert.ok(done.some((d) => d.status === "SUCCEEDED" && d.detail.includes("prepared")));
  const q = (await db.query.quotations.findFirst({ where: eq(S.quotations.technicalReportId, reportId) }))!;
  assert.equal(q.status, "DRAFT");
  assert.equal((await db.query.projects.findFirst({ where: eq(S.projects.id, project.id) }))!.status, "QUOTATION");
  const lines = await db.select().from(S.quotationItems).where(eq(S.quotationItems.quotationId, q.id));
  const jb = lines.find((l) => l.description.startsWith("Junction box"))!;
  assert.equal(jb.matchMethod, "SKU"); // exact SKU in the specification
  assert.equal(jb.status, "NEEDS_CONFIRMATION"); // priced, but a person confirms the match
  assert.ok(lines.filter((l) => l.status === "UNMAPPED").length >= 3); // AI not configured → manual mapping
  assert.ok(lines.every((l) => !["PRICED", "NEEDS_CONFIRMATION"].includes(l.status) || (l.unitCost !== null && l.unitPrice !== null)));
  assert.ok(lines.filter((l) => l.status !== "PRICED" && l.status !== "NEEDS_CONFIRMATION").every((l) => l.unitPrice === null));
  const blockers = JSON.parse(q.blockers) as string[];
  assert.ok(blockers.length > 0);
  const { submitForApproval } = await import("../src/lib/quotations/service");
  await assert.rejects(submitForApproval(admin, q.id), /Cannot submit/);
});

test("mapping, AI suggestions, unit conversion, discount escalation, owner approval and immutability", async () => {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq, and } = await import("drizzle-orm");
  const qs = await import("../src/lib/quotations/service");
  const { decideApproval } = await import("../src/lib/approval-actions");
  const { reportId, project } = await validatedReport();
  const item = async (sku: string) => (await db.query.products.findFirst({ where: eq(S.products.sku, sku) }))!;

  // AI suggests matches – only allowed candidates are accepted; they need confirmation
  process.env.OPENAI_API_KEY = "test";
  const cam = await item("CAM-IN4");
  const ups = await item("UPS-1K");
  aiReply = JSON.stringify({ matches: [{ ref: 0, productId: cam.id, reason: "indoor 4MP" }, { ref: 1, productId: cam.id, reason: "a camera is not a valid candidate for the recorder line" }] });
  let q = await qs.generateQuotation(reportId, { user: admin });
  delete process.env.OPENAI_API_KEY;
  await assert.rejects(qs.generateQuotation(reportId, { user: sales }), /cannot prepare/);
  let lines = await db.select().from(S.quotationItems).where(eq(S.quotationItems.quotationId, q.id));
  const byCat = (c: string) => lines.find((l) => l.bomCategory === c)!;
  assert.equal(byCat("CAMERA").matchMethod, "AI");
  assert.equal(byCat("CAMERA").status, "NEEDS_CONFIRMATION");
  assert.equal(lines[1].bomCategory, "RECORDER");
  assert.equal(lines.find((l) => l.bomCategory === "RECORDER")!.matchMethod, "NONE"); // out-of-category suggestion discarded

  // Manual mapping of every remaining line
  const map: Record<string, string> = { RECORDER: "NVR-16", STORAGE: "HDD-8", NETWORK: "SW-16P", CABLE: "CAT6", CONDUIT: "COND-20", CONNECTOR: "RJ45", POWER: "UPS-1K" };
  for (const l of lines) {
    const sku = map[l.bomCategory];
    if (sku && !l.productId) q = await qs.updateLine(admin, q.id, l.id, { productId: (await item(sku)).id });
  }
  lines = await db.select().from(S.quotationItems).where(eq(S.quotationItems.quotationId, q.id));
  const cable = byCat("CABLE") && lines.find((l) => l.bomCategory === "CABLE")!;
  assert.equal(cable.quantity, Math.ceil(cable.bomQuantity! / 305)); // metres → boxes
  assert.equal(lines.find((l) => l.bomCategory === "POWER")!.status, "MISSING_PRICE"); // UPS has no price: flagged, not estimated
  await assert.rejects(qs.submitForApproval(admin, q.id), /no price in use/);

  // Owner prices the UPS; confirm AI matches; re-price
  const p = await import("../src/lib/pricing/service");
  await p.saveItems(owner, [{ id: ups.id, sku: "UPS-1K", name: "1 kVA UPS", category: "POWER", brand: "", specs: "", unit: "unit", standardCost: 5200, notes: "", active: true }]);
  q = await qs.confirmAllMatches(admin, q.id);
  q = await qs.reprice(admin, q.id);
  assert.deepEqual(JSON.parse(q.blockers), []);
  assert.equal(q.cameraCount, 4);
  assert.equal(q.cableMeters, 312);
  assert.equal(q.installationCost, 4 * 1500 + 312 * 25 + 3000);

  // Quantity override needs a reason; added lines need a note
  const conn = lines.find((l) => l.bomCategory === "CONNECTOR")!;
  await assert.rejects(qs.updateLine(admin, q.id, conn.id, { quantity: 10 }), /reason/);
  q = await qs.updateLine(admin, q.id, conn.id, { quantity: 10, overrideReason: "spares" });
  await assert.rejects(qs.addLine(admin, q.id, { productId: (await item("JB-66")).id, quantity: 2, note: "" }), /Explain/);

  // Remembered mappings: a later quotation for an identical BOM line maps automatically
  const mem = await db.select().from(S.quotationItemMappings);
  assert.ok(mem.length >= 6, JSON.stringify([mem.map((m) => m.key), lines.map((l) => [l.bomCategory, l.matchMethod, l.status])]));

  // Discount: admin request → owner-only approval; owner applies
  const before = q.subtotal;
  const req = await qs.setDiscount(admin, q.id, { type: "PCT", value: 5, reason: "repeat client" });
  assert.equal(req.applied, false);
  await assert.rejects(qs.submitForApproval(admin, q.id), /discount request/);
  const discAppr = (await db.query.approvals.findFirst({ where: and(eq(S.approvals.type, "DISCOUNT"), eq(S.approvals.entityId, q.id)) }))!;
  await assert.rejects(decideApproval(discAppr.id, "APPROVED", admin), /Only the owner/);
  await decideApproval(discAppr.id, "APPROVED", owner);
  q = (await db.query.quotations.findFirst({ where: eq(S.quotations.id, q.id) }))!;
  assert.equal(q.discountAmount, Math.round(q.grossBeforeDiscount * 5) / 100);
  assert.ok(q.subtotal < before);

  // Submit → owner approval; locked; approved quotation immutable
  const appr = await qs.submitForApproval(admin, q.id);
  await assert.rejects(qs.updateTerms(admin, q.id, { paymentTerms: "x", warrantyTerms: "", validityDays: 30, notes: "" }), /cannot be changed/);
  await assert.rejects(decideApproval(appr.id, "APPROVED", admin), /Only the owner/);
  await decideApproval(appr.id, "REVISION_REQUESTED", owner, "Use 30-day terms");
  q = (await db.query.quotations.findFirst({ where: eq(S.quotations.id, q.id) }))!;
  assert.equal(q.status, "REVISION_REQUESTED");
  await qs.updateTerms(admin, q.id, { paymentTerms: "50% DP, balance in 30 days", warrantyTerms: "1 year", validityDays: 30, notes: "" });
  const appr2 = await qs.submitForApproval(admin, q.id);
  await decideApproval(appr2.id, "APPROVED", owner);
  q = (await db.query.quotations.findFirst({ where: eq(S.quotations.id, q.id) }))!;
  assert.equal(q.status, "APPROVED");
  assert.match(q.validUntil, /^\d{4}-\d{2}-\d{2}$/);
  const total = q.total;
  await p.saveItems(owner, [{ id: cam.id, sku: "CAM-IN4", name: "4MP indoor dome", category: "CAMERA", brand: "", specs: "", unit: "pc", standardCost: 9999, notes: "", active: true }]);
  await assert.rejects(qs.reprice(owner, q.id), /cannot be changed/);
  assert.equal((await db.query.quotations.findFirst({ where: eq(S.quotations.id, q.id) }))!.total, total);
  const msgs = await db.select().from(S.agentMessages).where(eq(S.agentMessages.projectId, project.id));
  assert.ok(msgs.some((m) => m.fromAgentKey === "cctv.quotation" && m.toAgentKey === "sales.proposal"));

  // New revision uses the remembered mappings and current prices
  const rev = await qs.newRevision(admin, q.id);
  assert.equal(rev.revision, 2);
  const revLines = await db.select().from(S.quotationItems).where(eq(S.quotationItems.quotationId, rev.id));
  assert.ok(revLines.filter((l) => l.bomItemId).every((l) => l.matchMethod === "MEMORY" || l.matchMethod === "SKU"));
  assert.equal(revLines.find((l) => l.bomCategory === "CAMERA")!.unitCost, 9999);
});
