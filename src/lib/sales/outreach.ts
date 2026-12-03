/**
 * Sales Development Agent: personalized introductions through authorized channels,
 * and requirement-gathering questions for engaged leads.
 */
import { leadReachable } from "@/lib/comms/optout";
import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { leads, messages } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent, hasTool } from "@/lib/agents/registry";
import { generateJson } from "@/lib/ai/provider";
import { queueOutbound, type OutboundResult } from "@/lib/comms/outbound";
import { transportStatus, type Channel } from "@/lib/comms/transports";
import { addActivity, logExecution } from "@/lib/log";
import { getSetting } from "@/lib/settings";
import { errorMessage } from "@/lib/util";
import { transcript, type LeadFull } from "./leads";
import { missingForDesign, parseRequirements } from "./requirements";

const Draft = z.object({ subject: z.string().default(""), message: z.string().min(10) });

/** Picks the first channel the lead may be contacted on, honoring permission basis and agent tools. */
export async function pickChannel(lead: Pick<LeadFull, "contactPermission" | "contact">, agentTools: (t: string) => boolean): Promise<Channel | null> {
  const policies = await getSetting("comms");
  const status = transportStatus();
  const ok = (c: Channel, tool: string) => policies[c].enabled && status[c].configured && agentTools(tool);
  const perm = lead.contactPermission;
  if (perm === "NONE") return null;
  if (lead.contact?.email && ok("EMAIL", "email")) return "EMAIL";
  if (perm === "BUSINESS_CONTACT") return null;
  if (lead.contact?.phone && ["INBOUND", "OPTED_IN"].includes(perm) && ok("SMS", "sms")) return "SMS";
  if (lead.contact?.messengerPsid && ok("MESSENGER", "messenger")) return "MESSENGER";
  return null;
}

export async function sendIntroduction(leadId: string, opts: { userId?: string } = {}): Promise<OutboundResult> {
  const agent = await getAgent(AGENT_KEYS.SDR);
  if (!agent || !can(agent, "comms.draft")) return { status: "BLOCKED", reason: "Sales Development Agent inactive or lacks permission" };
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId), with: { contact: true, company: true } });
  if (!lead) return { status: "BLOCKED", reason: "Lead not found" };
  const channel = await pickChannel(lead, (t) => hasTool(agent, t));
  if (!channel) return { status: "BLOCKED", reason: "No authorized & configured channel for this lead" };

  const history = await db.query.messages.findMany({ where: eq(messages.leadId, lead.id), orderBy: asc(messages.createdAt) });
  const inbound = history.some((m) => m.direction === "INBOUND");
  const system = await buildSystemPrompt(agent);
  const { data } = await generateJson(
    {
      purpose: "introduction",
      agentKey: agent.key,
      agentTier: agent.modelTier,
      system,
      refs: { leadId: lead.id },
      prompt: `${inbound ? "The customer contacted us first. Write a helpful first response." : "Write a personalized first introduction."}
Channel: ${channel} (${channel === "EMAIL" ? "max 140 words, include a subject" : "max 450 characters, no subject"}).
Recipient: ${lead.contact?.fullName ?? "there"}${lead.contact?.position ? `, ${lead.contact.position}` : ""}${lead.company ? ` at ${lead.company.name}` : ""}.
How we know them: ${lead.source} ${lead.sourceDetail} (basis: ${lead.contactPermission}).
Research brief: ${lead.research || "(none)"}
Known needs: ${lead.requirementsSummary || "(none)"}
${inbound ? `Conversation:\n${transcript(history)}` : ""}
Goal: explain briefly how MMRA can help with CCTV/security, ask one or two questions about their site, and offer a free site assessment or a short call. No prices.
Return JSON: {"subject": string, "message": string}`,
    },
    Draft,
  );

  const res = await queueOutbound({
    leadId: lead.id,
    channel,
    subject: data.subject || `CCTV solutions for ${lead.company?.name ?? "your site"}`,
    body: data.message,
    purpose: inbound ? "REPLY" : "INTRODUCTION",
    agentKey: agent.key,
    userId: opts.userId,
  });
  await addActivity(lead.id, "COMMUNICATION", `Introduction via ${channel}: ${res.status}${"reason" in res && res.reason ? ` (${res.reason})` : ""}`, { agentKey: agent.key, userId: opts.userId });
  return res;
}

/** Scheduled: introduce researched leads that have never been contacted. */
export async function runOutreachBatch(limit: number) {
  const agent = await getAgent(AGENT_KEYS.SDR);
  if (!agent || !can(agent, "comms.send")) return 0;
  const candidates = await db.query.leads.findMany({
    where: and(
      inArray(leads.stage, ["NEW_LEAD", "RESEARCHING"]),
      eq(leads.doNotContact, false),
      isNotNull(leads.researchedAt),
      inArray(leads.contactPermission, ["INBOUND", "OPTED_IN", "REFERRAL_INTRODUCED", "BUSINESS_CONTACT"]),
    ),
    orderBy: [desc(leads.score), asc(leads.createdAt)],
    limit: limit * 3,
  });
  let n = 0;
  for (const l of candidates) {
    if (n >= limit) break;
    const contacted = await db.query.messages.findFirst({
      where: and(eq(messages.leadId, l.id), eq(messages.direction, "OUTBOUND"), inArray(messages.status, ["SENT", "PENDING_APPROVAL", "QUEUED"])),
    });
    if (contacted) continue;
    if (!(await leadReachable(l))) continue;
    try {
      const res = await sendIntroduction(l.id);
      if (res.status === "DEFERRED") break;
      n++;
    } catch (e) {
      await logExecution({ agentKey: agent.key, action: "outreach.introduction", status: "FAILED", detail: errorMessage(e), entityType: "lead", entityId: l.id });
      break;
    }
  }
  return n;
}

/**
 * Gather CCTV requirements: when the customer's last message has gone unanswered for 10+ minutes
 * (no auto-reply), ask concisely for the details still missing for a technical design.
 */
export async function runRequirementQuestions(limit: number) {
  const agent = await getAgent(AGENT_KEYS.SDR);
  if (!agent || !can(agent, "comms.send")) return 0;
  const engaged = await db.query.leads.findMany({
    where: and(inArray(leads.stage, ["INTERESTED", "QUALIFIED"]), eq(leads.doNotContact, false)),
    with: { contact: true, company: true },
    limit: limit * 3,
  });
  let n = 0;
  for (const l of engaged) {
    if (n >= limit) break;
    const last = await db.query.messages.findFirst({ where: eq(messages.leadId, l.id), orderBy: desc(messages.createdAt) });
    if (!last || last.direction !== "INBOUND" || Date.now() - last.createdAt.getTime() < 10 * 60_000) continue;
    const missing = missingForDesign(parseRequirements(l.requirements));
    if (missing.length === 0) continue;
    const channel = ["EMAIL", "SMS", "MESSENGER"].includes(last.channel) ? (last.channel as Channel) : await pickChannel(l, (t) => hasTool(agent, t));
    if (!channel) continue;
    try {
      const history = await db.query.messages.findMany({ where: eq(messages.leadId, l.id), orderBy: asc(messages.createdAt) });
      const { data } = await generateJson(
        {
          purpose: "routine_reply",
          agentKey: agent.key,
          agentTier: agent.modelTier,
          system: await buildSystemPrompt(agent),
          refs: { leadId: l.id },
          prompt: `Conversation:\n${transcript(history)}\n\nReply to the customer's last message, then ask briefly for: ${missing.join(", ")}. ${channel === "EMAIL" ? "Max 130 words." : "Max 450 characters."}
Return JSON: {"subject": string, "message": string}`,
        },
        Draft,
      );
      await queueOutbound({ leadId: l.id, channel, subject: data.subject || `Re: ${l.title}`, body: data.message, purpose: "REPLY", agentKey: agent.key });
      n++;
    } catch (e) {
      await logExecution({ agentKey: agent.key, action: "outreach.requirements", status: "FAILED", detail: errorMessage(e), entityType: "lead", entityId: l.id });
      break;
    }
  }
  return n;
}
