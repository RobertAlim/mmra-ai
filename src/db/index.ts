/**
 * Database client.
 *  - Production / Neon:  DATABASE_URL=postgres://…   (node-postgres pool, TLS)
 *  - Local dev & tests:  DATABASE_URL=pglite://./data/pglite   (embedded PostgreSQL, no server needed)
 *                        DATABASE_URL=pglite://memory           (in-memory, used by the test suite)
 * Both are real PostgreSQL; the same migrations run on each.
 */
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

export type DB = NodePgDatabase<typeof schema>;

const g = globalThis as unknown as { __mmraDb?: DB; __mmraClose?: () => Promise<void> };

function createDb(): DB {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. See .env.example.");

  if (url.startsWith("pglite://")) {
    // Lazy-required so the embedded engine is never bundled into production code paths.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PGlite } = require("@electric-sql/pglite") as typeof import("@electric-sql/pglite");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { drizzle } = require("drizzle-orm/pglite") as typeof import("drizzle-orm/pglite");
    const target = url.slice("pglite://".length);
    const client = target === "memory" ? new PGlite() : new PGlite(target);
    g.__mmraClose = () => client.close();
    return drizzle(client, { schema }) as unknown as DB;
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Pool } = require("pg") as typeof import("pg");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { drizzle } = require("drizzle-orm/node-postgres") as typeof import("drizzle-orm/node-postgres");
  const local = /@(localhost|127\.0\.0\.1)(:|\/)/.test(url);
  const pool = new Pool({
    connectionString: url,
    max: Number(process.env.DATABASE_POOL_MAX || 5),
    ssl: local ? undefined : { rejectUnauthorized: true },
    idleTimeoutMillis: 10_000,
  });
  g.__mmraClose = () => pool.end();
  return drizzle(pool, { schema });
}

export const db: DB = new Proxy({} as DB, {
  get(_t, prop) {
    if (!g.__mmraDb) g.__mmraDb = createDb();
    const value = Reflect.get(g.__mmraDb as object, prop);
    return typeof value === "function" ? value.bind(g.__mmraDb) : value;
  },
});

export async function closeDb() {
  await g.__mmraClose?.();
  g.__mmraDb = undefined;
}

export { schema };
