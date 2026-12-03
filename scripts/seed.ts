/**
 * System seed (safe to re-run):
 *  - roles & permissions (RBAC)
 *  - the owner account from OWNER_EMAIL / OWNER_PASSWORD
 *  - the AI workforce definitions
 *  - starter company-knowledge entries, marked unapproved
 * It creates NO sample clients, leads, prices or projects.
 */
import "dotenv/config";
import { and, eq } from "drizzle-orm";
import { closeDb, db } from "../src/db";
import { knowledgeEntries, roles, userRoles, users } from "../src/db/schema";
import { ensureDefaultAgents } from "../src/lib/agents/registry";
import { hashPassword } from "../src/lib/password";
import { syncRbac } from "../src/lib/rbac";

async function main() {
  await syncRbac(db);
  console.log("Roles & permissions synchronized.");

  const email = (process.env.OWNER_EMAIL || "").trim().toLowerCase();
  const password = process.env.OWNER_PASSWORD || "";
  if (!email || password.length < 10 || password === "change-me") {
    throw new Error("Set OWNER_EMAIL and an OWNER_PASSWORD of at least 10 characters in .env before seeding.");
  }
  let owner = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (!owner) {
    [owner] = await db.insert(users).values({ email, name: process.env.OWNER_NAME || "Owner", passwordHash: hashPassword(password) }).returning();
    console.log(`Owner account created: ${email}`);
  }
  const ownerRole = await db.query.roles.findFirst({ where: eq(roles.key, "OWNER") });
  const has = await db.query.userRoles.findFirst({ where: and(eq(userRoles.userId, owner.id), eq(userRoles.roleId, ownerRole!.id)) });
  if (!has) await db.insert(userRoles).values({ userId: owner.id, roleId: ownerRole!.id });

  await ensureDefaultAgents();
  console.log("AI workforce ready.");

  if (!(await db.query.knowledgeEntries.findFirst())) {
    await db.insert(knowledgeEntries).values([
      { title: "Services offered", content: "Describe the CCTV services MMRA offers (design, supply, installation, maintenance). Edit and approve.", approved: false },
      { title: "Service area & business hours", content: "List the cities/provinces you serve and your business hours. Edit and approve.", approved: false },
      { title: "Site inspection policy", content: "Explain how site inspections are scheduled and whether they are free. Edit and approve.", approved: false },
      { title: "Warranty & after-sales support", content: "Describe warranty coverage and support. Edit and approve.", approved: false },
    ]);
    console.log("Starter knowledge entries added (unapproved).");
  }
}

main()
  .then(() => closeDb())
  .catch(async (e) => {
    console.error(e);
    await closeDb();
    process.exit(1);
  });
