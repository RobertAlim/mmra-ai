/** Phase 7 – Proposal Agent: approved quotation → proposal → owner release → archive → send → acceptance → AUTHORIZE PROJECT. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { makeUser, setupDb, startSmtpSink, stubOpenAI } from "./helpers";

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, tech: U, sup: U, sales: U;
let smtp: Awaited<ReturnType<typeof startSmtpSink>>;
let restore: (() => void) | null = null;
let aiReply = "{}";

before(async () => {
  smtp = await startSmtpSink();
  Object.assign(process.env, { EMAIL_DRIVER: "smtp", AI_PROVIDER: "openai", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), EMAIL_FROM: "MMRA <sales@mmra.ph>", APP_URL: "https://app.mmra.ph" });
  delete process.env.OPENAI_API_KEY;
  delete process.env.R2_ACCOUNT_ID;
  await setupDb();
  restore = stubOpenAI(() => aiReply);
  const { ensureDefaultAgents } = await import("../src/lib/agents/registry");
  await ensureDefaultAgents();
  owner = await makeUser("owner@mmra.ph", ["OWNER"]);
  admin = await makeUser("admin@mmra.ph", ["ADMIN"]);
  tech = await makeUser("tech@mmra.ph", ["TECHNICIAN"]);
  sup = await makeUser("sup@mmra.ph", ["TECHNICAL_SUPERVISOR"]);
  sales = await makeUser("sales@mmra.ph", ["SALES"]);
  const { setSetting, getSetting } = await import("../src/lib/settings");
  await setSetting("pricing", { ...(await getSetting("pricing")), vatRatePct: 12, installCostPerCamera: 1500, cableCostPerMeter: 25, mobilizationCost: 3000, minMarginPct: 10, quoteValidityDays: 30 });
  await setSetting("company", { ...(await getSetting("company")), name: "MMRA IT Solutions", phone: "0917 111 2222", email: "sales@mmra.ph" });
  const p = await import("../src/lib/pricing/service");
  const row = (sku: string, category: string, name: string, unit: string, standardCost: number, extra: Record<string, unknown> = {}) => ({ sku, name, category, brand: "", specs: "", unit, standardCost, notes: "", active: true, ...extra });
  await p.saveItems(owner, [
    row("CAM", "CAMERA", "4MP dome camera", "pc", 2500),
    row("NVR", "RECORDER", "NVR", "unit", 9000),
    row("HDD", "STORAGE", "Surveillance HDD", "pc", 4000),
    row("SW", "NETWORK", "PoE switch", "unit", 4000),
    row("CBL", "CABLE", "UTP Cat6 box", "box", 6000, { packQty: 305, packUnit: "m" }),
    row("CON", "ACCESSORY", "Conduit 3 m", "pc", 60, { packQty: 3, packUnit: "m" }),
    row("RJ", "ACCESSORY", "RJ45", "pc", 10),
    row("UPS", "POWER", "UPS", "unit", 5000),
  ]);
  for (const [k, v] of [["CAMERA", 30], ["RECORDER", 25], ["STORAGE", 20], ["NETWORK", 25], ["CABLE", 20], ["ACCESSORY", 40], ["POWER", 25], ["INSTALLATION", 30]] as const) await p.setMarkup(owner, k, v);
});
after(async () => {
  restore?.();
  smtp?.close();
  const { closeDb } = await import("../src/db");
  await closeDb();
});

async function approvedQuotation() {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { createClient } = await import("../src/lib/clients");
  const { createProject } = await import("../src/lib/projects");
  const ins = await import("../src/lib/inspections/service");
  const t = await import("../src/lib/technical/service");
  const qs = await import("../src/lib/quotations/service");
  const { decideApproval } = await import("../src/lib/approval-actions");
  const actor = { type: "USER" as const, id: null, label: "t" };
  const client = await createClient({ name: `Client ${randomUUID().slice(0, 5)}`, establishmentType: "Warehouse" } as never, actor, { fullName: "Ana Reyes", email: "ana@client.ph", phone: "" } as never);
  const project = await createProject({ name: "Warehouse CCTV", clientId: client.id, location: "Taguig", assignedTechnicianId: tech.id }, actor);
  const i = await ins.createInspection(tech, { projectId: project.id });
  const area = randomUUID();
  await ins.saveDocument(tech, i.id, {
    baseVersion: 1,
    document: {
      header: { inspectionType: "PHYSICAL", inspectionDate: "2026-12-03", internetAvailable: true, equipmentLocation: "Office" },
      areas: [{ id: area, name: "Floor", areaType: "INDOOR", lengthM: 20, widthM: 10, heightM: 3, plannedCameras: 4, measurementSource: "TECHNICIAN_MEASURED" }],
      drawings: [],
      cables: [{ id: randomUUID(), cameraLabel: "C1", areaId: area, cableType: "CAT6", measuredM: 120, conduitRequired: true, source: "TECHNICIAN_MEASURED" }],
      equipment: [],
      storage: [{ id: randomUUID(), cameras: 4, bitrateKbps: 2048, mode: "CONTINUOUS", retentionDays: 30 }],
      power: { items: [{ id: "p", device: "cams", quantity: 4, watts: 6 }], backupMinutes: 30, upsRequired: true },
    },
  });
  await ins.submitInspection(tech, i.id);
  const r = await t.runAnalysisNow(sup, i.id);
  const view = await t.getReportFor(sup, r.id);
  await t.validateReport(sup, r.id, { checklist: Object.fromEntries(t.VALIDATION_CHECKLIST.map((c) => [c.key, true])), notes: "", baseVersion: view.report.version });
  let q = await qs.generateQuotation(r.id, { user: admin });
  const map: Record<string, string> = { CAMERA: "CAM", RECORDER: "NVR", STORAGE: "HDD", NETWORK: "SW", CABLE: "CBL", CONDUIT: "CON", CONNECTOR: "RJ", POWER: "UPS" };
  for (const l of await db.select().from(S.quotationItems).where(eq(S.quotationItems.quotationId, q.id))) {
    const item = await db.query.products.findFirst({ where: eq(S.products.sku, map[l.bomCategory]) });
    if (item) q = await qs.updateLine(admin, q.id, l.id, { productId: item.id });
  }
  const appr = await qs.submitForApproval(admin, q.id);
  await decideApproval(appr.id, "APPROVED", owner);
  return { project, quotationId: q.id };
}

test("templates: placeholders, problems and deterministic PDF", async () => {
  const t = await import("../src/lib/proposals/template");
  const { renderProposalPdf } = await import("../src/lib/proposals/pdf");
  const { createHash } = await import("node:crypto");
  const f = t.fillPlaceholders("Dear {{client.contact}}, {{unknown.key}} at {{project.location}}", { "client.contact": "Ana", "project.location": "" });
  assert.equal(f.text, "Dear Ana, {{unknown.key}} at {{project.location}}");
  assert.deepEqual(f.unresolved, ["unknown.key", "project.location"]);
  const probs = t.sectionProblems([
    { key: "a", title: "A", kind: "AI", auto: null, body: `${t.PENDING_MARK} x`, source: "PENDING" },
    { key: "b", title: "B", kind: "TEXT", auto: null, body: "Hi {{client.name}}", source: "TEMPLATE" },
    { key: "c", title: "C", kind: "AUTO", auto: "PRICING", body: "", source: "AUTO" },
  ]);
  assert.equal(probs.length, 2);
  const snap = {
    number: "PRP-2026-0001", revision: 1, title: "Proposal ₱ test ≥", date: "2026-12-04T00:00:00.000Z",
    company: { name: "MMRA", address: "", phone: "", email: "", tin: "", tagline: "" },
    client: { name: "ACME", contact: "Ana", email: "a@b.ph" }, project: { code: "PRJ-1", name: "X", location: "" },
    sections: [{ key: "pricing", title: "Investment", kind: "AUTO" as const, auto: "PRICING" as const, body: "Intro", source: "AUTO" as const }],
    quotation: { number: "QT-1", currency: "PHP", lines: [{ sku: "A", name: "Cam", specification: "", quantity: 2, unit: "pc", unitPrice: 100, linePrice: 200 }], equipmentPrice: 200, installationPrice: 50, installationLabel: "Install", discountAmount: 0, discountReason: "", subtotal: 250, vatRate: 12, vatAmount: 30, total: 280, validUntil: "2027-01-01", paymentTerms: "", warrantyTerms: "" },
  };
  const a = await renderProposalPdf(snap);
  const b = await renderProposalPdf(snap);
  assert.equal(a.subarray(0, 5).toString(), "%PDF-");
  assert.equal(createHash("sha256").update(a).digest("hex"), createHash("sha256").update(b).digest("hex"));
});

test("full flow without AI: draft → pending sections block → owner release → archive → send → accept → AUTHORIZE PROJECT", async () => {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq, and } = await import("drizzle-orm");
  const { processTaskQueue } = await import("../src/lib/agents/tasks");
  const ps = await import("../src/lib/proposals/service");
  const { decideApproval } = await import("../src/lib/approval-actions");
  const { project, quotationId } = await approvedQuotation();

  const done = await processTaskQueue(5);
  assert.ok(done.some((d) => d.detail.includes("drafted")), JSON.stringify(done));
  let p = (await db.query.clientProposals.findFirst({ where: eq(S.clientProposals.quotationId, quotationId) }))!;
  assert.equal(p.status, "DRAFT");
  assert.equal(p.aiStatus, "UNAVAILABLE");
  assert.equal(p.recipientEmail, "ana@client.ph");
  assert.equal((await db.query.projects.findFirst({ where: eq(S.projects.id, project.id) }))!.status, "PROPOSAL");
  const sections = JSON.parse(p.sections) as { key: string; source: string; body: string }[];
  assert.equal(sections.find((s) => s.key === "executive_summary")!.source, "PENDING");
  assert.match(sections.find((s) => s.key === "cover_letter")!.body, /Dear Ana Reyes,.*Taguig.*4-camera/s);
  assert.match(sections.find((s) => s.key === "scope")!.body, /4 pc 4MP dome camera/);
  const blockers = await ps.proposalBlockers(p);
  assert.ok(blockers.some((b) => b.includes("Executive summary")));
  assert.ok(blockers.some((b) => b.includes("Why MMRA")));
  await assert.rejects(ps.submitForRelease(admin, p.id), /Cannot submit/);
  await assert.rejects(ps.updateSection(tech, p.id, "executive_summary", { title: "x", body: "y" }), /cannot edit/);

  for (const key of ["executive_summary", "proposed_solution", "why_us"]) {
    p = (await db.query.clientProposals.findFirst({ where: eq(S.clientProposals.id, p.id) }))!;
    await ps.updateSection(admin, p.id, key, { title: key === "why_us" ? "Why MMRA IT Solutions" : key, body: `Written by staff for ${key}.` }, p.version);
  }
  p = (await db.query.clientProposals.findFirst({ where: eq(S.clientProposals.id, p.id) }))!;
  assert.deepEqual(await ps.proposalBlockers(p), []);
  const appr = await ps.submitForRelease(admin, p.id, p.version);
  await assert.rejects(ps.sendToClient(admin, p.id), /released by the owner/);
  await assert.rejects(decideApproval(appr.id, "APPROVED", admin), /Only the owner/);
  await decideApproval(appr.id, "APPROVED", owner);
  p = (await db.query.clientProposals.findFirst({ where: eq(S.clientProposals.id, p.id) }))!;
  assert.equal(p.status, "APPROVED");
  assert.match(p.pdfSha256, /^[0-9a-f]{64}$/);
  assert.match(p.archiveNote, /not configured/);
  assert.ok(p.shareToken);
  const ver = await ps.approvedPdf(p);
  assert.equal(ver.verified, true);
  assert.equal(await ps.proposalByToken(p.shareToken!), null); // not visible before sending
  await assert.rejects(ps.updateSection(admin, p.id, "scope", { title: "Scope", body: "changed" }), /cannot be edited/);

  // Send (owner-released) → email with PDF attachment and private link
  await assert.rejects(ps.sendToClient(tech, p.id), /cannot send/);
  await ps.sendToClient(sales, p.id);
  const mail = smtp.messages.at(-1)!;
  assert.match(mail, /To: ana@client.ph/);
  assert.match(mail, /PRP-\d{4}-\d{4}\.pdf/);
  assert.match(mail, /https:\/\/app\.mmra\.ph\/p\//);
  p = (await db.query.clientProposals.findFirst({ where: eq(S.clientProposals.id, p.id) }))!;
  assert.equal(p.status, "SENT");
  assert.ok(await ps.proposalByToken(p.shareToken!));
  const sent = await db.select().from(S.messages).where(and(eq(S.messages.proposalId, p.id), eq(S.messages.status, "SENT")));
  assert.equal(sent.length, 1);

  // Client accepts → awaiting authorization; only AUTHORIZE PROJECT activates
  await assert.rejects(ps.recordClientResponse(sales, p.id, true, ""), /Note how/);
  await ps.recordClientResponse(sales, p.id, true, "Signed copy received by email 4 Dec");
  let proj = (await db.query.projects.findFirst({ where: eq(S.projects.id, project.id) }))!;
  assert.equal(proj.status, "AWAITING_AUTHORIZATION");
  assert.ok(proj.contractValue && proj.contractValue > 0);
  const act = (await db.query.approvals.findFirst({ where: and(eq(S.approvals.type, "PROJECT_ACTIVATION"), eq(S.approvals.entityId, project.id)) }))!;
  await assert.rejects(decideApproval(act.id, "APPROVED", owner), /AUTHORIZE PROJECT/);
  await assert.rejects(ps.authorizeProjectExecution(admin as never, project.id, { startDate: "2026-12-10", durationDays: 5 }), /Only the owner/);
  await ps.authorizeProjectExecution(owner as never, project.id, { startDate: "2026-12-10", durationDays: 5 });
  proj = (await db.query.projects.findFirst({ where: eq(S.projects.id, project.id) }))!;
  assert.equal(proj.status, "IN_PROGRESS");
  assert.ok(proj.executionAuthorizedAt);
  assert.equal((await db.query.approvals.findFirst({ where: eq(S.approvals.id, act.id) }))!.status, "APPROVED");
  const tasks = await db.select().from(S.tasks).where(eq(S.tasks.projectId, project.id));
  assert.equal(tasks.length, 9);
});

test("AI drafting: facts only; money mentions are discarded; owner may request revision", async () => {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const ps = await import("../src/lib/proposals/service");
  const { decideApproval } = await import("../src/lib/approval-actions");
  const { quotationId } = await approvedQuotation();
  process.env.OPENAI_API_KEY = "test";
  try {
    aiReply = JSON.stringify({ sections: { executive_summary: "You asked for coverage of the warehouse floor. Four cameras cover the main areas.", proposed_solution: "Total cost PHP 120,000 for four cameras." } });
    const p = await ps.generateProposal(quotationId, { user: admin });
    assert.equal(p.aiStatus, "PARTIAL");
    const secs = JSON.parse(p.sections) as { key: string; source: string; note?: string }[];
    assert.equal(secs.find((s) => s.key === "executive_summary")!.source, "AI");
    const sol = secs.find((s) => s.key === "proposed_solution")!;
    assert.equal(sol.source, "PENDING");
    assert.match(sol.note!, /mentioned money/);
    const prompt = JSON.stringify((await db.select().from(S.agentUsageLogs).where(eq(S.agentUsageLogs.purpose, "proposal_writing"))).length);
    assert.equal(prompt, "1");
    // Generate is idempotent per quotation
    assert.equal((await ps.generateProposal(quotationId, { user: admin })).id, p.id);
    for (const key of ["proposed_solution", "why_us"]) {
      const cur = (await db.query.clientProposals.findFirst({ where: eq(S.clientProposals.id, p.id) }))!;
      await ps.updateSection(admin, p.id, key, { title: key === "why_us" ? "Why us" : "Proposed solution", body: "Staff text." }, cur.version);
    }
    const appr = await ps.submitForRelease(admin, p.id);
    await decideApproval(appr.id, "REVISION_REQUESTED", owner, "Shorten the summary");
    const after = (await db.query.clientProposals.findFirst({ where: eq(S.clientProposals.id, p.id) }))!;
    assert.equal(after.status, "REVISION_REQUESTED");
    assert.equal(after.archiveSnapshot, "");
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});
