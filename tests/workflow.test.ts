/**
 * End-to-end sales → quotation → owner approvals → AUTHORIZE PROJECT workflow on PostgreSQL.
 * Only the OpenAI HTTP endpoint is stubbed; email goes through a real local SMTP server.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { makeUser, setupDb, startSmtpSink, stubOpenAI } from "./helpers";

let smtp: Awaited<ReturnType<typeof startSmtpSink>>;
let restore: () => void;

function aiReply(prompt: string) {
  if (prompt.includes("Classify the LAST customer message"))
    return JSON.stringify({ intent: "requirements", interestLevel: "HIGH", buyingSignals: ["asked for quote"], needsHuman: false, summary: "Wants 8 cameras" });
  if (prompt.includes("Assess using only evidence"))
    return JSON.stringify({
      need: "strong", budget: "some", authority: "strong", timeline: "some", evidence: ["customer email"],
      requirements: { propertyType: "warehouse", siteAddress: "Cavite", areas: [{ name: "Perimeter", environment: "outdoor", cameras: 6, notes: "" }, { name: "Office", environment: "indoor", cameras: 2, notes: "" }], recordingDays: 30, remoteViewing: true, nightVision: true },
      missingInfo: [], summary: "Qualified", recommendation: "ready_for_technical_assessment", disqualifyReason: "",
    });
  if (prompt.includes("APPROVED CATALOG")) {
    const ids = [...prompt.matchAll(/^([0-9a-f-]{36}) \| (\w+) \|/gm)].map((m) => ({ id: m[1], cat: m[2] }));
    const pick = (c: string) => ids.find((x) => x.cat === c)!.id;
    return JSON.stringify({ designSummary: "8-camera IP system", technicalSpecs: ["8x 4MP IP cameras", "8ch NVR"], items: [{ productId: pick("CAMERA"), quantity: 8, purpose: "coverage" }, { productId: pick("RECORDER"), quantity: 1, purpose: "recording" }], cableMeters: 150, assumptions: ["Power available"], risks: [] });
  }
  if (prompt.includes('"subject": string, "message": string'))
    return JSON.stringify({ subject: "Hello", message: `Hi, thanks for your interest. Could we schedule a site inspection? ${Math.random()}`, skip: false, skipReason: "" });
  if (prompt.includes('"reply": string')) return JSON.stringify({ reply: "Thanks!", escalate: false, escalateReason: "", capturedName: "", capturedEmail: "", capturedPhone: "" });
  return "OK";
}

before(async () => {
  smtp = await startSmtpSink();
  Object.assign(process.env, { EMAIL_DRIVER: "smtp", AI_PROVIDER: "openai", OPENAI_API_KEY: "test", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), EMAIL_FROM: "MMRA <sales@mmra.ph>" });
  await setupDb();
  restore = stubOpenAI(aiReply);
  const { ensureDefaultAgents } = await import("../src/lib/agents/registry");
  await ensureDefaultAgents();
});
after(async () => {
  restore?.();
  smtp?.close();
  const { closeDb } = await import("../src/db");
  await closeDb();
});

test("full workflow with owner checkpoints", async () => {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const { setSetting, getSetting } = await import("../src/lib/settings");
  const { recordInbound, analyzeInboundMessages } = await import("../src/lib/sales/conversations");
  const { runQualificationBatch } = await import("../src/lib/sales/qualification");
  const { runProposalBatch } = await import("../src/lib/sales/proposals");
  const { decideApproval } = await import("../src/lib/approval-actions");
  const { submitDealForApproval, authorizeProject } = await import("../src/lib/sales/deals");
  const { createProject } = await import("../src/lib/projects");

  const owner = await makeUser("owner@mmra.ph", ["OWNER"]);
  const admin = await makeUser("admin@mmra.ph", ["ADMIN"]);

  await setSetting("pricing", { ...(await getSetting("pricing")), vatRatePct: 12, installCostPerCamera: 800, cableCostPerMeter: 25, mobilizationCost: 1500, minMarginPct: 20 });
  for (const [c, m] of [["CAMERA", 35], ["RECORDER", 30], ["INSTALLATION", 40]] as const) await db.insert(S.pricingRules).values({ category: c, markupPct: m });
  await db.insert(S.products).values([
    { sku: "CAM4", name: "4MP Bullet", category: "CAMERA", supplierCost: 2000, costApproved: true },
    { sku: "NVR8", name: "8ch NVR", category: "RECORDER", supplierCost: 6000, costApproved: true },
  ]);

  // Step 1 – inbound requirement
  const r = await recordInbound({ channel: "EMAIL", from: "buyer@acme.ph", name: "Juan Buyer", companyName: "ACME Warehouse", body: "We need about 8 CCTV cameras for our warehouse in Cavite.", subject: "CCTV quote" });
  const leadId = r.leadId!;
  // Step 2 – project record
  const project = await createProject({ name: "ACME Warehouse – CCTV", leadId }, { type: "USER", id: admin.id, label: admin.email });
  assert.equal(project.status, "PLANNING");

  await analyzeInboundMessages();
  await runQualificationBatch(5);
  let lead = await db.query.leads.findFirst({ where: eq(S.leads.id, leadId) });
  assert.equal(lead?.stage, "TECHNICAL_ASSESSMENT");

  await runProposalBatch(3);
  const prop = await db.query.proposals.findFirst({ where: eq(S.proposals.leadId, leadId) });
  assert.equal(prop?.status, "PENDING_SEND_APPROVAL");
  const install = 8 * 800 + 150 * 25 + 1500;
  assert.equal(prop!.equipmentCost, 8 * 2000 + 6000);
  assert.equal(prop!.installationCost, install);
  const sub = 8 * 2700 + 7800 + install * 1.4;
  assert.ok(Math.abs(prop!.subtotal - sub) < 0.01);
  assert.ok(Math.abs(prop!.total - sub * 1.12) < 0.02);

  // Quotation release is owner-only now.
  const sendAppr = await db.query.approvals.findFirst({ where: and(eq(S.approvals.type, "PROPOSAL_SEND"), eq(S.approvals.entityId, prop!.id)) });
  await assert.rejects(decideApproval(sendAppr!.id, "APPROVED", admin), /Only the owner/);
  await decideApproval(sendAppr!.id, "APPROVED", owner);
  const sent = await db.query.messages.findFirst({ where: and(eq(S.messages.leadId, leadId), eq(S.messages.purpose, "PROPOSAL")) });
  assert.equal(sent?.status, "SENT", sent?.error ?? "");
  assert.ok(smtp.messages.some((m) => m.includes("Proposal")), "email reached SMTP");

  const deal = await submitDealForApproval(leadId, prop!.id, { paymentTerms: "50% DP", warrantyTerms: "1 yr", proposedTimeline: "2 weeks", otherTerms: "" }, { userId: admin.id });
  await assert.rejects(decideApproval(deal.id, "APPROVED", admin), /Only the owner/);
  await decideApproval(deal.id, "APPROVED", owner);

  let p = await db.query.projects.findFirst({ where: eq(S.projects.id, project.id) });
  assert.equal(p?.status, "AWAITING_AUTHORIZATION", "existing Step-2 project is reused");
  assert.equal(p?.executionAuthorizedAt, null);
  assert.equal((await db.query.projects.findMany()).length, 1);

  const handoff = await db.query.projectHandoffs.findFirst({ where: eq(S.projectHandoffs.leadId, leadId) });
  const act = await db.query.approvals.findFirst({ where: eq(S.approvals.type, "PROJECT_ACTIVATION") });
  assert.equal(act?.projectId, project.id);
  await assert.rejects(decideApproval(act!.id, "APPROVED", owner), /AUTHORIZE PROJECT/);
  await assert.rejects(authorizeProject(handoff!.id, admin), /Only the owner/);
  await authorizeProject(handoff!.id, owner);

  p = await db.query.projects.findFirst({ where: eq(S.projects.id, project.id) });
  assert.equal(p?.status, "IN_PROGRESS");
  assert.ok(p?.executionAuthorizedAt);
  lead = await db.query.leads.findFirst({ where: eq(S.leads.id, leadId) });
  assert.equal(lead?.stage, "PROJECT_ACTIVATED");
  const tasks = await db.query.tasks.findMany({ where: eq(S.tasks.projectId, project.id) });
  assert.equal(tasks.length, 9);
  const audit = await db.query.auditLogs.findMany({ where: eq(S.auditLogs.action, "project.authorize") });
  assert.equal(audit.length, 1);
});

test("communication safeguards still hold on PostgreSQL", async () => {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { recordInbound } = await import("../src/lib/sales/conversations");
  const { queueOutbound } = await import("../src/lib/comms/outbound");
  const { createLead } = await import("../src/lib/sales/leads");
  const { sendIntroduction } = await import("../src/lib/sales/outreach");
  const admin = await db.query.users.findFirst({ where: eq(S.users.email, "admin@mmra.ph") });

  const r = await recordInbound({ channel: "EMAIL", from: "nope@x.ph", body: "hello, info please" });
  const a = await queueOutbound({ leadId: r.leadId!, channel: "EMAIL", subject: "Hi", body: "Same text", purpose: "GENERAL", userId: admin!.id });
  const b = await queueOutbound({ leadId: r.leadId!, channel: "EMAIL", subject: "Hi", body: "Same text", purpose: "GENERAL", userId: admin!.id });
  assert.equal(a.status, "SENT");
  assert.equal(b.status, "SKIPPED_DUPLICATE");
  await recordInbound({ channel: "EMAIL", from: "nope@x.ph", body: "STOP" });
  const c = await queueOutbound({ leadId: r.leadId!, channel: "EMAIL", subject: "Hi", body: "Another", purpose: "GENERAL", userId: admin!.id });
  assert.equal(c.status, "BLOCKED");

  const none = await createLead({ contactName: "No Perm", email: "np@np.ph", source: "MANUAL", contactPermission: "NONE", createdBy: { userId: admin!.id } });
  assert.equal((await sendIntroduction(none.lead.id)).status, "BLOCKED");
});

test("analytics aggregate correctly on PostgreSQL", async () => {
  const { salesAnalytics, aiCostPerEntity } = await import("../src/lib/sales/analytics");
  const a = await salesAnalytics();
  assert.equal(typeof a.revenue.approvedRevenue, "number");
  assert.ok(a.revenue.approvedRevenue > 0);
  const per = await aiCostPerEntity();
  assert.ok(per.perPurpose.length > 0);
  assert.equal(typeof per.perPurpose[0].cost, "number");
});
