/**
 * Automated follow-up management: configurable intervals & max attempts, proposal reminders,
 * scheduled activities. Follow-ups stop on reply, decline, opt-out, or when the deal leaves the
 * automatable stages. Duplicate messages are prevented by the outbound policy engine.
 */
import { and, asc, count, desc, eq, gt, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { followUps, leads, messages } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent } from "@/lib/agents/registry";
import { generateJson } from "@/lib/ai/provider";
import { queueOutbound } from "@/lib/comms/outbound";
import { NO_AUTOMATION_STAGES, type StageKey } from "@/lib/constants";
import { addActivity, logExecution } from "@/lib/log";
import { getSetting } from "@/lib/settings";
import { createTask } from "@/lib/tasks";
import { addDays, errorMessage } from "@/lib/util";
import { transcript } from "./leads";

async function refreshNextFollowUp(leadId: string) {
  const next = await db.query.followUps.findFirst({
    where: and(eq(followUps.leadId, leadId), eq(followUps.status, "PENDING")),
    orderBy: asc(followUps.dueAt),
  });
  await db.update(leads).set({ nextFollowUpAt: next?.dueAt ?? null }).where(eq(leads.id, leadId));
}

export async function scheduleNoResponseFollowUp(leadId: string, channel: string, previousId?: string | null) {
  const cfg = await getSetting("followups");
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead || lead.doNotContact || NO_AUTOMATION_STAGES.includes(lead.stage as StageKey)) return null;

  // The follow-up that produced this message is finished; it must not block the next attempt.
  const previous = previousId ? await db.query.followUps.findFirst({ where: eq(followUps.id, previousId) }) : null;
  if (previous && previous.status === "PENDING") {
    await db.update(followUps).set({ status: "DONE", outcome: "Sent" }).where(eq(followUps.id, previous.id));
  }

  const pending = await db.query.followUps.findFirst({
    where: and(eq(followUps.leadId, leadId), eq(followUps.status, "PENDING"), eq(followUps.kind, "NO_RESPONSE")),
  });
  if (pending) return pending;

  const since = lead.lastInboundAt ?? new Date(0);
  const [{ done }] = await db
    .select({ done: count() })
    .from(followUps)
    .where(and(eq(followUps.leadId, leadId), eq(followUps.kind, "NO_RESPONSE"), eq(followUps.status, "DONE"), gt(followUps.createdAt, since)));
  const attempt = previous?.kind === "NO_RESPONSE" ? previous.attempt + 1 : done + 1;
  if (attempt > cfg.maxAttempts) {
    await addActivity(leadId, "FOLLOW_UP", `Maximum follow-up attempts (${cfg.maxAttempts}) reached without a response. Automated follow-ups stopped.`, {
      agentKey: AGENT_KEYS.FOLLOW_UP,
    });
    await createTask({
      title: "No response after maximum follow-ups – decide next step",
      description: "Consider a phone call, a different channel, or marking the lead as Lost.",
      leadId,
      assignedToOwner: false,
      priority: "LOW",
      createdBy: AGENT_KEYS.FOLLOW_UP,
    });
    return null;
  }
  const days = cfg.intervalsDays[Math.min(attempt - 1, cfg.intervalsDays.length - 1)] ?? 3;
  const [row] = await db
    .insert(followUps)
    .values({ leadId, kind: "NO_RESPONSE", channel, dueAt: addDays(new Date(), days), attempt, createdBy: AGENT_KEYS.FOLLOW_UP })
    .returning();
  await refreshNextFollowUp(leadId);
  return row;
}

export async function scheduleProposalReminders(leadId: string, proposalId: string, channel = "EMAIL") {
  const cfg = await getSetting("followups");
  let attempt = 1;
  for (const d of cfg.proposalReminderDays) {
    await db.insert(followUps).values({
      leadId,
      proposalId,
      kind: "PROPOSAL_REMINDER",
      channel,
      dueAt: addDays(new Date(), d),
      attempt: attempt++,
      createdBy: AGENT_KEYS.FOLLOW_UP,
    });
  }
  await refreshNextFollowUp(leadId);
}

export async function scheduleActivity(leadId: string, dueAt: Date, note: string, createdBy: string) {
  await db.insert(followUps).values({ leadId, kind: "SCHEDULED_ACTIVITY", channel: "TASK", dueAt, note, createdBy });
  await refreshNextFollowUp(leadId);
}

/** Customer replied: stop "no response" chasing and proposal reminders. */
export async function onCustomerReply(leadId: string) {
  await db
    .update(followUps)
    .set({ status: "CANCELLED", outcome: "Customer replied" })
    .where(and(eq(followUps.leadId, leadId), eq(followUps.status, "PENDING"), inArray(followUps.kind, ["NO_RESPONSE", "PROPOSAL_REMINDER"])));
  await refreshNextFollowUp(leadId);
}

const FollowUpDraft = z.object({
  subject: z.string().default(""),
  message: z.string().min(5),
  skip: z.boolean().default(false),
  skipReason: z.string().default(""),
});

export async function runDueFollowUps(limit = 20) {
  const agent = await getAgent(AGENT_KEYS.FOLLOW_UP);
  const due = await db.query.followUps.findMany({
    where: and(eq(followUps.status, "PENDING"), lte(followUps.dueAt, new Date())),
    orderBy: asc(followUps.dueAt),
    limit,
    with: { lead: { with: { contact: true, company: true } } },
  });
  let processed = 0;
  for (const fu of due) {
    const lead = fu.lead;
    const close = async (status: string, outcome: string, messageId?: string) => {
      await db.update(followUps).set({ status, outcome, messageId: messageId ?? null }).where(eq(followUps.id, fu.id));
      await refreshNextFollowUp(lead.id);
    };

    if (fu.kind === "SCHEDULED_ACTIVITY") {
      await createTask({ title: `Scheduled sales activity: ${fu.note || "follow up"}`, leadId: lead.id, priority: "NORMAL", createdBy: fu.createdBy, dedupe: false });
      await close("DONE", "Task created");
      processed++;
      continue;
    }
    if (lead.doNotContact) {
      await close("CANCELLED", "Do-not-contact");
      continue;
    }
    if (NO_AUTOMATION_STAGES.includes(lead.stage as StageKey) && fu.kind === "NO_RESPONSE") {
      await close("CANCELLED", `Stage ${lead.stage} – automation stopped`);
      continue;
    }
    if (fu.kind === "PROPOSAL_REMINDER" && lead.stage !== "PROPOSAL_SENT") {
      await close("CANCELLED", "Proposal no longer awaiting response");
      continue;
    }
    if (lead.lastInboundAt && lead.lastInboundAt > fu.createdAt) {
      await close("CANCELLED", "Customer replied");
      continue;
    }
    if (!agent || !agent.active || !can(agent, "followups.manage") || !can(agent, "comms.draft")) {
      await logExecution({ agentKey: AGENT_KEYS.FOLLOW_UP, action: "followup.run", status: "BLOCKED", detail: "Follow-up Agent inactive or lacks permission", entityType: "lead", entityId: lead.id });
      return processed;
    }

    try {
      const history = await db.query.messages.findMany({ where: eq(messages.leadId, lead.id), orderBy: asc(messages.createdAt) });
      const previousOutbound = history.filter((m) => m.direction === "OUTBOUND" && m.status === "SENT").slice(-3);
      const system = await buildSystemPrompt(agent);
      const { data } = await generateJson(
        {
          purpose: "follow_up",
          agentKey: agent.key,
          agentTier: agent.modelTier,
          system,
          refs: { leadId: lead.id, proposalId: fu.proposalId },
          prompt: `Write follow-up #${fu.attempt} (${fu.kind === "PROPOSAL_REMINDER" ? "reminder about the proposal/quotation we sent" : "the customer has not responded"}) via ${fu.channel}.
Customer: ${lead.contact?.fullName ?? "Customer"}${lead.company ? ` of ${lead.company.name}` : ""}.
Conversation so far:
${transcript(history) || "(no messages)"}

Do NOT repeat any of these previous messages verbatim:
${previousOutbound.map((m) => `- ${m.body.slice(0, 300)}`).join("\n") || "(none)"}
${fu.channel === "EMAIL" ? "Keep it under 120 words." : "Keep it under 300 characters."}
If following up would be inappropriate based on the conversation (e.g. customer declined), set skip=true with a reason.
Return JSON: {"subject": string, "message": string, "skip": boolean, "skipReason": string}`,
        },
        FollowUpDraft,
      );
      if (data.skip) {
        await close("SKIPPED", data.skipReason || "Agent judged follow-up inappropriate");
        await addActivity(lead.id, "FOLLOW_UP", `Follow-up skipped: ${data.skipReason}`, { agentKey: agent.key });
        continue;
      }
      if (!can(agent, "comms.send")) {
        await createTask({ title: "Review & send drafted follow-up", description: data.message, leadId: lead.id, createdBy: agent.key });
        await close("DONE", "Drafted – sending not permitted for agent; task created");
        continue;
      }
      const res = await queueOutbound({
        leadId: lead.id,
        channel: fu.channel as "EMAIL" | "SMS" | "MESSENGER",
        subject: data.subject || `Following up – ${lead.title}`,
        body: data.message,
        purpose: "FOLLOW_UP",
        agentKey: agent.key,
        followUpId: fu.id,
        proposalId: fu.proposalId,
      });
      if (res.status === "DEFERRED") {
        await db.update(followUps).set({ dueAt: new Date(Date.now() + 60 * 60 * 1000), outcome: `Deferred: ${res.reason}` }).where(eq(followUps.id, fu.id));
      } else if (res.status === "SENT" || res.status === "PENDING_APPROVAL") {
        await close("DONE", res.status === "SENT" ? "Sent" : "Awaiting approval", res.messageId);
        await addActivity(lead.id, "FOLLOW_UP", `Follow-up #${fu.attempt} ${res.status === "SENT" ? "sent" : "drafted for approval"} via ${fu.channel}`, { agentKey: agent.key });
      } else if (res.status === "SKIPPED_DUPLICATE") {
        await close("SKIPPED", res.reason, res.messageId);
      } else {
        await close(res.status === "FAILED" ? "FAILED" : "SKIPPED", res.reason ?? res.status);
      }
      processed++;
    } catch (e) {
      await logExecution({ agentKey: AGENT_KEYS.FOLLOW_UP, action: "followup.run", status: "FAILED", detail: errorMessage(e), entityType: "lead", entityId: lead.id });
      // try again in an hour rather than hammering a failing provider
      await db.update(followUps).set({ dueAt: new Date(Date.now() + 60 * 60 * 1000), outcome: `Error: ${errorMessage(e)}` }).where(eq(followUps.id, fu.id));
    }
  }
  return processed;
}

export async function followUpStats() {
  const rows = await db.select({ status: followUps.status, kind: followUps.kind, n: count() }).from(followUps).groupBy(followUps.status, followUps.kind);
  // Response rate: follow-up messages sent that were followed by a customer reply.
  const sent = await db.query.messages.findMany({
    where: and(eq(messages.purpose, "FOLLOW_UP"), eq(messages.status, "SENT")),
    orderBy: desc(messages.sentAt),
    limit: 1000,
  });
  let replied = 0;
  for (const m of sent) {
    if (!m.leadId || !m.sentAt) continue;
    const reply = await db.query.messages.findFirst({
      where: and(eq(messages.leadId, m.leadId), eq(messages.direction, "INBOUND"), gt(messages.createdAt, m.sentAt)),
    });
    if (reply) replied++;
  }
  return { byStatus: rows, sent: sent.length, replied, responseRate: sent.length ? (replied / sent.length) * 100 : 0 };
}
