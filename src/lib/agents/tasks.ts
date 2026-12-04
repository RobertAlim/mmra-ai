/**
 * Durable agent work queue on `agent_tasks`.
 * Work is enqueued by the workflow (e.g. an inspection submission) and executed by the scheduler tick
 * (worker or /api/cron), or immediately on request. Failed tasks retry with backoff up to maxAttempts.
 */
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentTasks } from "@/db/schema";
import { logExecution, notify } from "@/lib/log";
import { errorMessage } from "@/lib/util";

export const TASK_TYPES = { TECHNICAL_ANALYSIS: "TECHNICAL_ANALYSIS", QUOTATION_PREP: "QUOTATION_PREP", PROPOSAL_PREP: "PROPOSAL_PREP" } as const;

export type TaskHandler = (task: typeof agentTasks.$inferSelect) => Promise<string>;
const handlers: Record<string, TaskHandler> = {};

/** Handlers register themselves by task type (keeps this module free of feature imports). */
export function registerTaskHandler(type: string, fn: TaskHandler) {
  handlers[type] = fn;
}

const STALE_LOCK_MS = 15 * 60 * 1000;

export async function enqueueTask(input: { agentKey: string; type: string; payload: Record<string, unknown>; projectId?: string | null; createdBy: string; dedupeKey?: string; priority?: number }) {
  if (input.dedupeKey) {
    const open = await db
      .select({ id: agentTasks.id })
      .from(agentTasks)
      .where(and(eq(agentTasks.type, input.type), inArray(agentTasks.status, ["QUEUED", "RUNNING"]), sql`${agentTasks.payload}::jsonb ->> 'dedupeKey' = ${input.dedupeKey}`))
      .limit(1);
    if (open.length) return { id: open[0].id, deduped: true };
  }
  const [t] = await db
    .insert(agentTasks)
    .values({
      agentKey: input.agentKey,
      type: input.type,
      payload: JSON.stringify({ ...input.payload, ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}) }),
      projectId: input.projectId ?? null,
      priority: input.priority ?? 5,
      createdBy: input.createdBy,
    })
    .returning();
  return { id: t.id, deduped: false };
}

/** Atomically claims one task (SKIP LOCKED keeps parallel workers apart). */
async function claim(taskId?: string) {
  const res = await db.execute(sql`
    update agent_tasks set status = 'RUNNING', locked_at = now(), attempts = attempts + 1, updated_at = now()
    where id = (
      select id from agent_tasks
      where ${taskId ? sql`id = ${taskId} and status = 'QUEUED'` : sql`status = 'QUEUED' and run_after <= now()`}
      order by priority asc, created_at asc
      limit 1
      for update skip locked
    )
    returning id`);
  const rows = (res as unknown as { rows: { id: string }[] }).rows ?? (res as unknown as { id: string }[]);
  const id = rows[0]?.id;
  return id ? db.query.agentTasks.findFirst({ where: eq(agentTasks.id, id) }) : undefined;
}

async function execute(task: typeof agentTasks.$inferSelect) {
  const handler = handlers[task.type];
  const started = Date.now();
  if (!handler) {
    await db.update(agentTasks).set({ status: "FAILED", error: `No handler for task type ${task.type}`, completedAt: new Date() }).where(eq(agentTasks.id, task.id));
    return { id: task.id, status: "FAILED", detail: "no handler" };
  }
  try {
    const detail = await handler(task);
    await db.update(agentTasks).set({ status: "SUCCEEDED", result: detail, error: null, completedAt: new Date(), lockedAt: null }).where(eq(agentTasks.id, task.id));
    await logExecution({ agentKey: task.agentKey, action: `task.${task.type.toLowerCase()}`, status: "SUCCESS", detail, durationMs: Date.now() - started, taskId: task.id });
    return { id: task.id, status: "SUCCEEDED", detail };
  } catch (e) {
    const msg = errorMessage(e);
    const final = task.attempts >= task.maxAttempts;
    await db
      .update(agentTasks)
      .set(final ? { status: "FAILED", error: msg, completedAt: new Date(), lockedAt: null } : { status: "QUEUED", error: msg, lockedAt: null, runAfter: new Date(Date.now() + 60_000 * 2 ** task.attempts) })
      .where(eq(agentTasks.id, task.id));
    await logExecution({ agentKey: task.agentKey, action: `task.${task.type.toLowerCase()}`, status: "FAILED", detail: msg, durationMs: Date.now() - started, taskId: task.id });
    if (final) await notify("URGENT", `Agent task failed: ${task.type.replaceAll("_", " ").toLowerCase()}`, msg, task.projectId ? `/projects/${task.projectId}` : "/workforce");
    return { id: task.id, status: final ? "FAILED" : "RETRY", detail: msg };
  }
}

/** Runs one specific queued task now (e.g. "Run analysis now"). */
export async function runTaskNow(taskId: string) {
  const task = await claim(taskId);
  if (!task) return null;
  return execute(task);
}

/** Processes up to `limit` due tasks. Called by the scheduler tick. */
export async function processTaskQueue(limit = 3) {
  // Recover tasks whose worker died mid-run.
  await db
    .update(agentTasks)
    .set({ status: "QUEUED", lockedAt: null })
    .where(and(eq(agentTasks.status, "RUNNING"), lte(agentTasks.lockedAt, new Date(Date.now() - STALE_LOCK_MS))));
  const out: { id: string; status: string; detail: string }[] = [];
  for (let i = 0; i < limit; i++) {
    const task = await claim();
    if (!task) break;
    out.push(await execute(task));
  }
  return out;
}

export async function openTasksFor(type: string, dedupeKey: string) {
  return db
    .select()
    .from(agentTasks)
    .where(and(eq(agentTasks.type, type), sql`${agentTasks.payload}::jsonb ->> 'dedupeKey' = ${dedupeKey}`))
    .orderBy(asc(agentTasks.createdAt));
}
