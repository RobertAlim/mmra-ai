/** Phase 2 – clients, contacts, structured requirements, project management. Real PostgreSQL (PGlite). */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { makeUser, setupDb, stubOpenAI } from "./helpers";

let restore: () => void;
const actor = { type: "USER" as const, id: null, label: "tester@mmra.ph" };

before(async () => {
  Object.assign(process.env, { AI_PROVIDER: "openai", OPENAI_API_KEY: "test" });
  await setupDb();
  const { ensureDefaultAgents } = await import("../src/lib/agents/registry");
  await ensureDefaultAgents();
  restore = stubOpenAI((prompt) => {
    if (prompt.includes("Client's request (verbatim)"))
      return JSON.stringify({
        requirements: { propertyType: "School", siteAddress: "Pasay City", approxCameraCount: 100, coverage: "both", resolution: "1080p", recordingDays: 7, expandable: true },
        missingInfo: ["mobile monitoring", "backup power"],
        questionsForClient: ["Do you need to view cameras on a phone?", "Do you need UPS backup, and for how long?"],
        summary: "100-camera school system in Pasay City",
      });
    return "OK";
  });
});
after(async () => {
  restore?.();
  const { closeDb } = await import("../src/db");
  await closeDb();
});

test("clients: create, duplicate guard, validation, activity & audit", async () => {
  const { createClient, updateClient } = await import("../src/lib/clients");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const c = await createClient({ name: "ABC School", establishmentType: "School", city: "Pasay City", email: "INFO@abc.edu.ph" }, actor, { fullName: "Maria Santos", phone: "0917 123 4567" });
  assert.equal(c.email, "info@abc.edu.ph");
  await assert.rejects(createClient({ name: "  abc school " }, actor), /already exists/);
  await assert.rejects(createClient({ name: "Bad Email Co", email: "nope" }, actor), /not valid/);
  await updateClient(c.id, { name: "ABC School", establishmentType: "School", city: "Pasay", email: "info@abc.edu.ph" }, actor);
  const acts = await db.query.clientActivities.findMany({ where: eq(S.clientActivities.clientId, c.id) });
  assert.ok(acts.some((a) => a.content.includes("Client created")));
  assert.ok(acts.some((a) => a.content.includes("city")));
  const audits = await db.query.auditLogs.findMany({ where: eq(S.auditLogs.entityId, c.id) });
  assert.ok(audits.some((a) => a.action === "client.create") && audits.some((a) => a.action === "client.update"));
  const contacts = await db.query.clientContacts.findMany({ where: eq(S.clientContacts.clientId, c.id) });
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].isPrimary, true);
  assert.equal(contacts[0].phone, "+639171234567");
});

test("contacts: exactly one primary, archive promotes the next, duplicate email blocked", async () => {
  const { createClient, addContact, archiveContact, setPrimaryContact } = await import("../src/lib/clients");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { and, eq, isNull } = await import("drizzle-orm");
  const c = await createClient({ name: "XYZ Building" }, actor);
  const a = await addContact(c.id, { fullName: "First", email: "first@xyz.ph" }, actor);
  const b = await addContact(c.id, { fullName: "Second" }, actor);
  await assert.rejects(addContact(c.id, { fullName: "Dup", email: "FIRST@xyz.ph" }, actor), /already uses/);
  const primaries = async () => (await db.query.clientContacts.findMany({ where: and(eq(S.clientContacts.clientId, c.id), eq(S.clientContacts.isPrimary, true), isNull(S.clientContacts.deletedAt)) })).map((x) => x.id);
  assert.deepEqual(await primaries(), [a.id]);
  await setPrimaryContact(c.id, b.id);
  assert.deepEqual(await primaries(), [b.id]);
  await archiveContact(b.id, actor);
  assert.deepEqual(await primaries(), [a.id]);
});

test("archive / restore clients, blocked when a project is in progress", async () => {
  const { createClient, archiveClient, restoreClient, listClients } = await import("../src/lib/clients");
  const { createProject, changeProjectStatus } = await import("../src/lib/projects");
  const c = await createClient({ name: "Archive Me Inc" }, actor);
  await archiveClient(c.id, actor, "duplicate");
  assert.ok(!(await listClients()).some((x) => x.id === c.id));
  assert.ok((await listClients({ archived: true })).some((x) => x.id === c.id));
  await restoreClient(c.id, actor);
  assert.ok((await listClients({ q: "archive me" })).some((x) => x.id === c.id));
  const p = await createProject({ name: "Busy project", clientId: c.id }, actor);
  await changeProjectStatus(p.id, "IN_PROGRESS", { ...actor, system: true });
  await assert.rejects(archiveClient(c.id, actor, ""), /cannot be archived/);
  const listed = (await listClients({ q: "archive me" }))[0];
  assert.equal(listed.projects, 1);
  assert.equal(listed.openProjects, 1);
});

test("project from a lead carries client, contact and requirements; missing items are listed", async () => {
  const { createLead } = await import("../src/lib/sales/leads");
  const { createProject } = await import("../src/lib/projects");
  const { projectRequirementsView } = await import("../src/lib/project-requirements");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { lead } = await createLead({ contactName: "Jose Cruz", companyName: "PQR Warehouse", email: "jose@pqr.ph", source: "REFERRAL", contactPermission: "REFERRAL_INTRODUCED", permissionEvidence: "Introduced by client", createdBy: {} });
  await db.update(S.leads).set({ requirements: JSON.stringify({ propertyType: "Warehouse", approxCameraCount: 12, recordingDays: 30 }) }).where(eq(S.leads.id, lead.id));
  const p = await createProject({ name: "PQR – CCTV", leadId: lead.id }, actor);
  assert.equal(p.clientId, lead.clientId);
  assert.equal(p.siteContactId, lead.contactId);
  const v = await projectRequirementsView(p.id);
  assert.equal(v.req.approxCameraCount, 12);
  assert.deepEqual(v.missing, ["project location", "indoor / outdoor coverage", "mobile monitoring requirement", "backup power requirement"]);
});

test("Sales Agent intake records only stated facts, lists missing items and hands off to the Coordinator", async () => {
  const { createProject } = await import("../src/lib/projects");
  const { intakeRequirements, projectRequirementsView } = await import("../src/lib/project-requirements");
  const { createClient } = await import("../src/lib/clients");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const client = await createClient({ name: "Pasay Science High" }, actor, { fullName: "Principal", phone: "09171112222" });
  const p = await createProject({ name: "School CCTV", clientId: client.id }, actor);
  await db.update(S.projects).set({ requirements: JSON.stringify({ notes: "Gate guard asked for plate-readable view", recordingDays: 14 }) }).where(eq(S.projects.id, p.id));
  const r = await intakeRequirements(p.id, "We need 100 CCTV cameras for our school in Pasay City, indoor and outdoor, 1080p, seven days of recording, expandable later.", actor);
  const v = await projectRequirementsView(p.id);
  assert.equal(v.req.approxCameraCount, 100);
  assert.equal(v.req.coverage, "both");
  assert.equal(v.req.recordingDays, 7, "client's newly stated value replaces the old one");
  assert.equal(v.req.notes, "Gate guard asked for plate-readable view", "existing values are not blanked");
  assert.equal(v.req.remoteViewing, null);
  assert.deepEqual(r.missing, ["mobile monitoring requirement", "backup power requirement"]);
  const msg = await db.query.agentMessages.findFirst({ where: eq(S.agentMessages.projectId, p.id) });
  assert.equal(msg?.kind, "REQUEST_INFO");
  assert.equal(msg?.toAgentKey, "executive.ceo");
  const usage = await db.query.agentUsageLogs.findMany({ where: eq(S.agentUsageLogs.projectId, p.id) });
  assert.equal(usage.length, 1);
  const proj = await db.query.projects.findFirst({ where: eq(S.projects.id, p.id) });
  assert.equal(proj?.establishmentType, "School");
  assert.equal(proj?.location, "Pasay City");
});

test("assignments validate roles and notify the assignee", async () => {
  const { createProject, assignProject } = await import("../src/lib/projects");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const tech = await makeUser("tech1@mmra.ph", ["TECHNICIAN"]);
  const salesUser = await makeUser("sales1@mmra.ph", ["SALES"]);
  const p = await createProject({ name: "Assign test" }, actor);
  await assert.rejects(assignProject(p.id, { technicianId: salesUser.id, salesId: null }, actor), /not an active technician/);
  await assignProject(p.id, { technicianId: tech.id, salesId: salesUser.id }, actor);
  const n = await db.query.notifications.findMany({ where: eq(S.notifications.userId, tech.id) });
  assert.equal(n.length, 1);
  assert.match(n[0].title, /New project assigned/);
  const { dashboardData } = await import("../src/lib/dashboard");
  const d = await dashboardData({ technicianId: tech.id });
  assert.equal(d.pipelineTotal, 1, "technician dashboard only counts assigned projects");
});

test("archive / restore projects and leads with guards", async () => {
  const { createProject, archiveProject, restoreProject, changeProjectStatus } = await import("../src/lib/projects");
  const { createLead, archiveLead, restoreLead, changeStage } = await import("../src/lib/sales/leads");
  const p = await createProject({ name: "Archive project" }, actor);
  await assert.rejects(archiveProject(p.id, actor, " "), /reason/);
  await archiveProject(p.id, actor, "client cancelled");
  await restoreProject(p.id, actor);
  await changeProjectStatus(p.id, "AWAITING_AUTHORIZATION", { ...actor, system: true });
  await assert.rejects(archiveProject(p.id, actor, "x"), /cannot be archived/);

  const by = { userId: (await makeUser("salesx@mmra.ph", ["SALES"])).id, email: "salesx@mmra.ph" };
  const { lead } = await createLead({ contactName: "Spam", email: "spam@x.ph", source: "MANUAL", contactPermission: "NONE", createdBy: {} });
  await archiveLead(lead.id, by, "spam");
  await restoreLead(lead.id, by);
  await changeStage(lead.id, "AWAITING_OWNER_APPROVAL", { system: true });
  await assert.rejects(archiveLead(lead.id, by, "x"), /cannot be archived/);
});

test("route permissions for the new client pages", async () => {
  const { canAccessRoute, ROLE_DEFS } = await import("../src/lib/rbac");
  const perms = (k: string) => ROLE_DEFS.find((r) => r.key === k)!.permissions as string[];
  assert.equal(canAccessRoute(perms("TECHNICIAN"), "/clients"), false);
  assert.equal(canAccessRoute(perms("SALES"), "/clients/abc"), true);
  assert.equal(canAccessRoute(perms("TECHNICAL_SUPERVISOR"), "/clients"), true);
  assert.ok(!perms("TECHNICAL_SUPERVISOR").includes("clients.manage"));
});
