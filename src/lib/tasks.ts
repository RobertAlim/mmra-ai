import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { tasks } from "@/db/schema";

export async function createTask(input: {
  title: string;
  description?: string;
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  department?: string;
  assigneeAgentKey?: string | null;
  assignedToOwner?: boolean;
  dueAt?: Date | null;
  leadId?: string | null;
  projectId?: string | null;
  createdBy?: string;
  /** Skip creation when an open task with the same title already exists for the lead/project. */
  dedupe?: boolean;
}) {
  if (input.dedupe !== false) {
    const conds = [eq(tasks.title, input.title), eq(tasks.status, "OPEN")];
    if (input.leadId) conds.push(eq(tasks.leadId, input.leadId));
    if (input.projectId) conds.push(eq(tasks.projectId, input.projectId));
    const existing = await db.query.tasks.findFirst({ where: and(...conds) });
    if (existing) return existing;
  }
  const [row] = await db
    .insert(tasks)
    .values({
      title: input.title,
      description: input.description ?? "",
      priority: input.priority ?? "NORMAL",
      department: input.department ?? "SALES",
      assigneeAgentKey: input.assigneeAgentKey ?? null,
      assignedToOwner: input.assignedToOwner ?? false,
      dueAt: input.dueAt ?? null,
      leadId: input.leadId ?? null,
      projectId: input.projectId ?? null,
      createdBy: input.createdBy ?? "system",
    })
    .returning();
  return row;
}
