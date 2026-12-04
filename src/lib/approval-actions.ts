/**
 * Single entry point for approval decisions. Enforces who may decide what, then runs the
 * type-specific workflow. PROJECT_ACTIVATION can only be approved through AUTHORIZE PROJECT.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { approvals, campaigns, messages, proposals } from "@/db/schema";
import { OWNER_ONLY_APPROVALS, type ApprovalType } from "./constants";
import { dispatchMessage, dedupeHashFor } from "./comms/outbound";
import { addActivity, logExecution } from "./log";
import { safeLaunch } from "./sales/campaigns";
import { onActivationDecision, onDealDecision } from "./sales/deals";
import { sendProposal } from "./sales/proposals";
import { createTask } from "./tasks";
import { AGENT_KEYS } from "./agents/registry";
import { audit } from "./security";

export type Decision = "APPROVED" | "REJECTED" | "REVISION_REQUESTED";

export async function decideApproval(
  approvalId: string,
  decision: Decision,
  user: { id: string; email: string; permissions: string[] },
  note = "",
  edits?: { body?: string; subject?: string },
) {
  const appr = await db.query.approvals.findFirst({ where: eq(approvals.id, approvalId) });
  if (!appr) throw new Error("Approval not found");
  if (!["PENDING", "REVISION_REQUESTED"].includes(appr.status) || (appr.status === "REVISION_REQUESTED" && appr.type !== "PROJECT_ACTIVATION"))
    throw new Error(`Approval already ${appr.status.toLowerCase()}`);
  const type = appr.type as ApprovalType;
  const needed = OWNER_ONLY_APPROVALS.includes(type) ? "approvals.decide_financial" : "approvals.decide";
  if (!user.permissions.includes(needed)) throw new Error(OWNER_ONLY_APPROVALS.includes(type) ? "Only the owner can decide this approval" : "You are not allowed to decide this approval");
  if (type === "PROJECT_ACTIVATION" && decision === "APPROVED") throw new Error("Use the AUTHORIZE PROJECT action to activate a project");
  if (decision !== "APPROVED" && type !== "OUTBOUND_MESSAGE" && !note.trim()) throw new Error("Please add a note explaining the decision");

  await db.update(approvals).set({ status: decision, decidedById: user.id, decidedAt: new Date(), decisionNote: note || null }).where(eq(approvals.id, approvalId));

  try {
    switch (type) {
      case "OUTBOUND_MESSAGE": {
        const msg = await db.query.messages.findFirst({ where: eq(messages.id, appr.entityId) });
        if (!msg) break;
        if (decision === "APPROVED") {
          if (edits?.body?.trim() && edits.body.trim() !== msg.body.trim()) {
            await db
              .update(messages)
              .set({ body: edits.body.trim(), subject: edits.subject ?? msg.subject, dedupeHash: dedupeHashFor(msg.leadId ?? "", msg.channel, edits.body) })
              .where(eq(messages.id, msg.id));
          }
          await db.update(messages).set({ status: "QUEUED" }).where(eq(messages.id, msg.id));
          const res = await dispatchMessage(msg.id);
          if (res.status !== "SENT") throw new Error(`Approved but not sent: ${"reason" in res ? res.reason : res.status}`);
        } else {
          await db.update(messages).set({ status: "REJECTED", error: note || null }).where(eq(messages.id, msg.id));
          if (decision === "REVISION_REQUESTED" && msg.leadId)
            await createTask({ title: "Rewrite message per reviewer notes", description: `${note}\n\nOriginal:\n${msg.body}`, leadId: msg.leadId, assigneeAgentKey: msg.agentKey, createdBy: user.email });
          if (msg.followUpId && msg.leadId) {
            // A rejected follow-up must not block the next scheduled attempt forever.
            const { scheduleNoResponseFollowUp } = await import("./sales/followups");
            if (decision === "REVISION_REQUESTED") await scheduleNoResponseFollowUp(msg.leadId, msg.channel);
          }
        }
        break;
      }
      case "PROPOSAL_SEND": {
        if (decision === "APPROVED") await sendProposal(appr.entityId, { userId: user.id });
        else {
          await db.update(proposals).set({ status: decision === "REJECTED" ? "DRAFT" : "REVISION_REQUESTED" }).where(eq(proposals.id, appr.entityId));
          if (appr.leadId) await createTask({ title: "Revise proposal before sending", description: note, leadId: appr.leadId, assigneeAgentKey: AGENT_KEYS.PROPOSAL, createdBy: user.email });
        }
        break;
      }
      case "CAMPAIGN_LAUNCH": {
        if (decision === "APPROVED") await safeLaunch(appr.entityId);
        else {
          await db.update(campaigns).set({ status: "DRAFT" }).where(eq(campaigns.id, appr.entityId));
          await createTask({ title: "Revise campaign per reviewer notes", description: note, assigneeAgentKey: AGENT_KEYS.DIGITAL_MARKETING, createdBy: user.email });
        }
        break;
      }
      case "PROPOSAL_RELEASE": {
        const { onProposalDecision } = await import("./proposals/service");
        await onProposalDecision(approvalId, decision, note, user.id);
        break;
      }
      case "QUOTATION_APPROVAL": {
        const { onQuotationDecision } = await import("./quotations/service");
        await onQuotationDecision(approvalId, decision, note, user.id);
        break;
      }
      case "DISCOUNT": {
        const { onDiscountDecision } = await import("./quotations/service");
        await onDiscountDecision(approvalId, decision, note, user.id);
        break;
      }
      case "SALES_DEAL":
        await onDealDecision(approvalId, decision, note, user.id);
        break;
      case "PROJECT_ACTIVATION":
        if (appr.entityType === "project") {
          const { onProjectActivationDecision } = await import("./proposals/service");
          await onProjectActivationDecision(approvalId, decision as "REJECTED" | "REVISION_REQUESTED", note, user.id);
        } else await onActivationDecision(approvalId, decision as "REJECTED" | "REVISION_REQUESTED", note, user.id);
        break;
    }
  } catch (e) {
    // Roll the decision back so it can be retried once the underlying problem is fixed.
    await db.update(approvals).set({ status: appr.status, decidedById: null, decidedAt: null }).where(eq(approvals.id, approvalId));
    await logExecution({ action: `approval.${type.toLowerCase()}`, status: "FAILED", entityType: "approval", entityId: approvalId, detail: e instanceof Error ? e.message : String(e) });
    throw e;
  }

  if (appr.leadId && type !== "SALES_DEAL" && type !== "PROJECT_ACTIVATION")
    await addActivity(appr.leadId, "APPROVAL", `${appr.title}: ${decision.toLowerCase().replace("_", " ")} by ${user.email}${note ? ` – ${note}` : ""}`, { userId: user.id });
  await logExecution({ action: `approval.${type.toLowerCase()}`, status: "SUCCESS", entityType: "approval", entityId: approvalId, detail: `${decision} by ${user.email}` });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.email, action: `approval.${decision.toLowerCase()}`, entityType: appr.entityType, entityId: appr.entityId, projectId: appr.projectId, detail: { type, note } });
}
