import { db } from "@/db";
import { agentExecutions, leadActivities, notifications } from "@/db/schema";
import { truncate } from "./util";

export type LogStatus = "SUCCESS" | "FAILED" | "SKIPPED" | "BLOCKED";

export async function logExecution(input: {
  agentKey?: string | null;
  action: string;
  status: LogStatus;
  detail?: string;
  entityType?: string;
  entityId?: string;
  durationMs?: number;
  taskId?: string | null;
}) {
  await db.insert(agentExecutions).values({
    taskId: input.taskId ?? null,
    agentKey: input.agentKey ?? null,
    action: input.action,
    status: input.status,
    detail: truncate(input.detail ?? "", 8000),
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    durationMs: input.durationMs ?? null,
  });
}

/** Runs `fn`, records duration and outcome in the execution log, and rethrows errors. */
export async function withExecutionLog<T>(
  meta: { agentKey?: string | null; action: string; entityType?: string; entityId?: string },
  fn: () => Promise<T>,
  describe?: (result: T) => string,
): Promise<T> {
  const started = Date.now();
  try {
    const result = await fn();
    await logExecution({ ...meta, status: "SUCCESS", detail: describe ? describe(result) : "", durationMs: Date.now() - started });
    return result;
  } catch (e) {
    await logExecution({
      ...meta,
      status: "FAILED",
      detail: e instanceof Error ? `${e.message}` : String(e),
      durationMs: Date.now() - started,
    });
    throw e;
  }
}

export async function addActivity(leadId: string, type: string, content: string, by?: { agentKey?: string; userId?: string }) {
  await db.insert(leadActivities).values({
    leadId,
    type,
    content: truncate(content, 8000),
    agentKey: by?.agentKey ?? null,
    userId: by?.userId ?? null,
  });
}

export async function notify(
  level: "INFO" | "IMPORTANT" | "URGENT",
  title: string,
  body: string,
  link?: string,
  target?: { userId?: string | null; roleKey?: string | null },
) {
  await db.insert(notifications).values({ level, title, body: truncate(body, 2000), link: link ?? null, userId: target?.userId ?? null, roleKey: target?.roleKey ?? null });
}
