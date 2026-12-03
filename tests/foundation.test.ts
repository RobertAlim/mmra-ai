import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { makeUser, setupDb } from "./helpers";

let db: Awaited<ReturnType<typeof setupDb>>;
before(async () => {
  db = await setupDb();
});
after(async () => {
  const { closeDb } = await import("../src/db");
  await closeDb();
});

test("migrations create the Phase 1 schema", async () => {
  const { sql } = await import("drizzle-orm");
  const res = await db.execute(sql`select table_name from information_schema.tables where table_schema = 'public'`);
  const names = new Set(((res as unknown as { rows: { table_name: string }[] }).rows).map((r) => r.table_name));
  for (const t of ["users", "roles", "permissions", "role_permissions", "user_roles", "sessions", "clients", "client_contacts", "leads", "projects", "project_activities", "approvals", "notifications", "audit_logs", "system_settings", "ai_agents", "agent_tasks", "agent_executions", "agent_messages", "agent_usage_logs"]) {
    assert.ok(names.has(t), `missing table ${t}`);
  }
});

test("roles and permissions load per user", async () => {
  const owner = await makeUser("owner@test.ph", ["OWNER"]);
  const tech = await makeUser("tech@test.ph", ["TECHNICIAN"]);
  const both = await makeUser("both@test.ph", ["SALES", "TECHNICIAN"]);
  assert.equal(owner.role, "OWNER");
  assert.ok(owner.permissions.includes("approvals.decide_financial"));
  assert.ok(!tech.permissions.includes("pricing.view"));
  assert.equal(both.role, "SALES");
  assert.ok(both.permissions.includes("leads.manage") && both.permissions.includes("inspections.edit_assigned"));
});

test("passwords are hashed with scrypt and verified", async () => {
  const { hashPassword, verifyPassword } = await import("../src/lib/password");
  const h = hashPassword("s3cret-pass!");
  assert.match(h, /^scrypt:/);
  assert.ok(verifyPassword("s3cret-pass!", h));
  assert.ok(!verifyPassword("wrong", h));
});

test("rate limiter blocks after the limit within the window", async () => {
  const { rateLimit, clearRateLimit } = await import("../src/lib/security");
  const results: boolean[] = [];
  for (let i = 0; i < 7; i++) results.push(await rateLimit("login:email:x@y.z", 5, 900));
  assert.deepEqual(results, [true, true, true, true, true, false, false]);
  await clearRateLimit("login:email:x@y.z");
  assert.equal(await rateLimit("login:email:x@y.z", 5, 900), true);
});

test("projects get sequential codes, log activity, and guard workflow-controlled statuses", async () => {
  const { createProject, changeProjectStatus } = await import("../src/lib/projects");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const actor = { type: "USER" as const, id: null, label: "tester" };
  const a = await createProject({ name: "ABC School – Main Campus", clientName: "ABC School", establishmentType: "School", location: "Pasay City" }, actor);
  const b = await createProject({ name: "XYZ Building", clientName: "XYZ" }, actor);
  const y = new Date().getFullYear();
  assert.equal(a.code, `PRJ-${y}-0001`);
  assert.equal(b.code, `PRJ-${y}-0002`);
  assert.equal(a.status, "PLANNING");
  await changeProjectStatus(a.id, "SITE_INSPECTION", actor);
  await assert.rejects(changeProjectStatus(a.id, "IN_PROGRESS", actor), /approval workflow/);
  await assert.rejects(changeProjectStatus(a.id, "COMPLETED", actor), /approval workflow/);
  const acts = await db.query.projectActivities.findMany({ where: eq(S.projectActivities.projectId, a.id) });
  assert.ok(acts.some((x) => x.type === "STATUS_CHANGE"));
  const audits = await db.query.auditLogs.findMany({ where: eq(S.auditLogs.projectId, a.id) });
  assert.ok(audits.length >= 2);
});

test("numeric money columns round-trip as numbers", async () => {
  const S = await import("../src/db/schema");
  const [p] = await db.insert(S.products).values({ sku: "CAM-1", name: "Cam", category: "CAMERA", supplierCost: 1234.56 }).returning();
  assert.equal(typeof p.supplierCost, "number");
  assert.equal(p.supplierCost, 1234.56);
});

test("dashboard figures compute from live records", async () => {
  const { dashboardData } = await import("../src/lib/dashboard");
  const d = await dashboardData();
  assert.equal(d.pipelineTotal, 2);
  assert.equal(d.kpis.siteInspections, 0); // Phase 3: counts inspection records (none created here), not project stages
  assert.equal(d.activity.length, 7);
  assert.ok(d.activity[6].value >= 3);
});
