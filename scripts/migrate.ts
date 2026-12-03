/** Applies pending SQL migrations from ./drizzle (Neon/PostgreSQL or embedded pglite). */
import "dotenv/config";
import path from "node:path";
import { closeDb, db } from "../src/db";

async function main() {
  const folder = path.join(process.cwd(), "drizzle");
  if (process.env.DATABASE_URL?.startsWith("pglite://")) {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(db as never, { migrationsFolder: folder });
  } else {
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(db, { migrationsFolder: folder });
  }
  console.log("Migrations applied.");
  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb();
  process.exit(1);
});
