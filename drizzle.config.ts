import "dotenv/config";
import { defineConfig } from "drizzle-kit";

// Migrations are generated with `npm run db:generate` and applied with `npm run db:migrate`
// (scripts/migrate.ts – works for Neon/PostgreSQL and the embedded pglite database).
export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL?.startsWith("postgres") ? process.env.DATABASE_URL : "postgres://localhost/unused" },
});
