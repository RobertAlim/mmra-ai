/** Rate limiting and audit logging shared by auth, public endpoints and server actions. */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, rateLimits } from "@/db/schema";
import { truncate } from "./util";

/**
 * Fixed-window rate limit stored in PostgreSQL (works across serverless instances).
 * Returns true when the call is allowed.
 */
export async function rateLimit(key: string, limit: number, windowSec: number) {
  const rows = await db.execute<{ count: number }>(sql`
    insert into ${rateLimits} (key, count, window_start) values (${key}, 1, now())
    on conflict (key) do update set
      count = case when ${rateLimits.windowStart} < now() - make_interval(secs => ${windowSec}) then 1 else ${rateLimits.count} + 1 end,
      window_start = case when ${rateLimits.windowStart} < now() - make_interval(secs => ${windowSec}) then now() else ${rateLimits.windowStart} end
    returning count`);
  const list = (Array.isArray(rows) ? rows : (rows as { rows: { count: number }[] }).rows) as { count: number }[];
  return Number(list[0]?.count ?? 0) <= limit;
}

export async function clearRateLimit(key: string) {
  await db.execute(sql`delete from ${rateLimits} where key = ${key}`);
}

export interface AuditInput {
  actorType: "USER" | "AGENT" | "SYSTEM" | "PUBLIC";
  actorId?: string | null;
  actorLabel?: string;
  action: string;
  entityType?: string;
  entityId?: string;
  projectId?: string | null;
  detail?: unknown;
  ip?: string;
}

export async function audit(input: AuditInput) {
  await db.insert(auditLogs).values({
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    actorLabel: input.actorLabel ?? "",
    action: input.action,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    projectId: input.projectId ?? null,
    detail: truncate(typeof input.detail === "string" ? input.detail : input.detail === undefined ? "" : JSON.stringify(input.detail), 8000),
    ip: input.ip ?? "",
  });
}
