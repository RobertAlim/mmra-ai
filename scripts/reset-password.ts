/**
 * Resets a user's password from the command line and signs them out everywhere.
 *   npm run user:reset-password -- owner@mmra.ph "NewStrongPassword"
 */
import "dotenv/config";
import { and, eq, isNull } from "drizzle-orm";
import { closeDb, db } from "../src/db";
import { sessions, users } from "../src/db/schema";
import { hashPassword } from "../src/lib/password";
import { audit, clearRateLimit } from "../src/lib/security";

async function main() {
  const [email, password] = process.argv.slice(2);
  if (!email || !password) throw new Error('Usage: npm run user:reset-password -- <email> "<new password>"');
  if (password.length < 10) throw new Error("Password must be at least 10 characters");
  const user = await db.query.users.findFirst({ where: eq(users.email, email.trim().toLowerCase()) });
  if (!user) throw new Error(`No user with email ${email}`);
  await db.update(users).set({ passwordHash: hashPassword(password), active: true }).where(eq(users.id, user.id));
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));
  await clearRateLimit(`login:email:${user.email}`);
  await audit({ actorType: "SYSTEM", actorLabel: "cli", action: "user.password_reset", entityType: "user", entityId: user.id });
  console.log(`Password reset for ${user.email}. Existing sessions were signed out.`);
}

main()
  .then(() => closeDb())
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await closeDb();
    process.exit(1);
  });
