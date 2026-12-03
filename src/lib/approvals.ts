import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { approvals } from "@/db/schema";
import { APPROVAL_TYPES, type ApprovalType } from "./constants";
import { notify } from "./log";

export async function createApproval(input: {
  type: ApprovalType;
  title: string;
  summary?: string;
  payload: unknown;
  entityType: string;
  entityId: string;
  leadId?: string | null;
  projectId?: string | null;
  amount?: number | null;
  supportingDocuments?: { label: string; url: string }[];
  requestedBy: string;
}) {
  // Never stack duplicate pending approvals for the same entity/type.
  const existing = await db.query.approvals.findFirst({
    where: and(
      eq(approvals.type, input.type),
      eq(approvals.entityType, input.entityType),
      eq(approvals.entityId, input.entityId),
      eq(approvals.status, "PENDING"),
    ),
  });
  if (existing) return existing;

  const [row] = await db
    .insert(approvals)
    .values({
      type: input.type,
      title: input.title,
      summary: input.summary ?? "",
      payload: JSON.stringify(input.payload),
      entityType: input.entityType,
      entityId: input.entityId,
      leadId: input.leadId ?? null,
      projectId: input.projectId ?? null,
      amount: input.amount ?? null,
      supportingDocuments: JSON.stringify(input.supportingDocuments ?? []),
      requestedBy: input.requestedBy,
      requestedByType: input.requestedBy.includes("@") ? "USER" : "AGENT",
    })
    .returning();

  const urgent = input.type === "SALES_DEAL" || input.type === "PROJECT_ACTIVATION";
  await notify(urgent ? "URGENT" : "IMPORTANT", `Approval needed: ${APPROVAL_TYPES[input.type]}`, input.title, `/approvals/${row.id}`);
  return row;
}

export async function pendingApprovals(types?: ApprovalType[]) {
  const rows = await db.query.approvals.findMany({
    where: eq(approvals.status, "PENDING"),
    orderBy: desc(approvals.createdAt),
    with: { lead: true },
  });
  return types ? rows.filter((r) => types.includes(r.type as ApprovalType)) : rows;
}

export async function cancelPendingApprovals(entityType: string, entityId: string, note: string) {
  await db
    .update(approvals)
    .set({ status: "CANCELLED", decisionNote: note, decidedAt: new Date() })
    .where(and(eq(approvals.entityType, entityType), eq(approvals.entityId, entityId), eq(approvals.status, "PENDING")));
}

/** Human-readable requester: agent key, or the user's email. */
export async function requesterLabel(by: { agentKey?: string; userId?: string }) {
  if (by.agentKey) return by.agentKey;
  if (by.userId) {
    const { users } = await import("@/db/schema");
    const u = await db.query.users.findFirst({ where: eq(users.id, by.userId) });
    if (u) return u.email;
  }
  return "staff";
}
