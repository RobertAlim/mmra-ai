/**
 * Inbound customer communication: recording, opt-out keywords, AI replies to routine inquiries,
 * response analysis (interest detection, declines, escalation).
 */
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { campaigns, clientContacts, leads, messages } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent } from "@/lib/agents/registry";
import { generateJson } from "@/lib/ai/provider";
import { cancelAutomatedFollowUps, isOptOutRequest, recordOptOut } from "@/lib/comms/optout";
import { queueOutbound } from "@/lib/comms/outbound";
import type { Channel } from "@/lib/comms/transports";
import { addActivity, logExecution, notify } from "@/lib/log";
import { getSetting } from "@/lib/settings";
import { createTask } from "@/lib/tasks";
import { errorMessage, normalizeEmail, normalizePhone, truncate } from "@/lib/util";
import { onCustomerReply } from "./followups";
import { changeStage, createLead, findContact, openLeadForContact, recomputeScore, transcript } from "./leads";

const SOURCE_BY_CHANNEL: Record<Channel, string> = {
  EMAIL: "EMAIL",
  SMS: "SMS",
  MESSENGER: "FACEBOOK",
  WEBSITE_CHAT: "WEBSITE_CHAT",
};

export interface InboundInput {
  channel: Channel;
  from: string; // email / phone / PSID / chat session id
  body: string;
  subject?: string;
  externalId?: string;
  name?: string;
  email?: string;
  phone?: string;
  companyName?: string;
  campaignCode?: string;
  /** Explicit consent given (e.g. inquiry form checkbox). */
  consentText?: string;
  sourceOverride?: string;
}

export async function recordInbound(input: InboundInput) {
  const identity = {
    email: input.channel === "EMAIL" ? input.from : input.email,
    phone: input.channel === "SMS" ? input.from : input.phone,
    messengerPsid: input.channel === "MESSENGER" ? input.from : undefined,
    webChatSession: input.channel === "WEBSITE_CHAT" ? input.from : undefined,
  };

  if (input.externalId) {
    const dup = await db.query.messages.findFirst({ where: eq(messages.externalId, input.externalId) });
    if (dup) return { leadId: dup.leadId, messageId: dup.id, duplicate: true, optedOut: false };
  }

  let campaignId: string | null = null;
  if (input.campaignCode) {
    const c = await db.query.campaigns.findFirst({ where: eq(campaigns.code, input.campaignCode) });
    campaignId = c?.id ?? null;
  }

  const contact = await findContact(identity);
  let lead = contact ? await openLeadForContact(contact.id) : null;
  if (contact) {
    // Enrich the existing contact with newly supplied identifiers.
    const patch: Partial<typeof clientContacts.$inferInsert> = {};
    if (input.name && (contact.fullName === "Unknown" || contact.fullName.startsWith("Website visitor"))) patch.fullName = input.name;
    if (identity.email && !contact.email) patch.email = normalizeEmail(identity.email);
    if (identity.phone && !contact.phone) patch.phone = normalizePhone(identity.phone);
    if (identity.messengerPsid && !contact.messengerPsid) patch.messengerPsid = identity.messengerPsid;
    if (identity.webChatSession && !contact.webChatSession) patch.webChatSession = identity.webChatSession;
    if (Object.keys(patch).length) await db.update(clientContacts).set(patch).where(eq(clientContacts.id, contact.id));
  }
  if (!lead) {
    const created = await createLead({
      contactName: input.name || (input.channel === "WEBSITE_CHAT" ? "Website visitor" : "Unknown"),
      companyName: input.companyName,
      ...identity,
      source: input.sourceOverride ?? SOURCE_BY_CHANNEL[input.channel],
      sourceDetail: input.subject ? truncate(input.subject, 120) : "",
      contactPermission: input.consentText ? "OPTED_IN" : "INBOUND",
      permissionEvidence: input.consentText ?? `Customer initiated contact via ${input.channel} on ${new Date().toISOString()}`,
      campaignId,
      createdBy: { agentKey: AGENT_KEYS.SDR },
    });
    lead = created.lead;
  }

  const [msg] = await db
    .insert(messages)
    .values({
      leadId: lead.id,
      channel: input.channel,
      direction: "INBOUND",
      status: "RECEIVED",
      fromAddress: input.from,
      subject: input.subject ?? "",
      body: input.body,
      externalId: input.externalId ?? null,
      campaignId,
    })
    .returning();

  const now = new Date();
  await db
    .update(leads)
    .set({
      lastInboundAt: now,
      ...(["NONE", "BUSINESS_CONTACT"].includes(lead.contactPermission)
        ? { contactPermission: "INBOUND", permissionEvidence: `Customer replied via ${input.channel} on ${now.toISOString()}` }
        : {}),
      ...(campaignId && !lead.campaignId ? { campaignId } : {}),
    })
    .where(eq(leads.id, lead.id));
  await addActivity(lead.id, "COMMUNICATION", `${input.channel} received: ${truncate(input.body, 200)}`);

  if (isOptOutRequest(input.body)) {
    await recordOptOut({ channel: input.channel, address: input.from, source: "KEYWORD", reason: truncate(input.body, 200), leadId: lead.id });
    await db.update(messages).set({ analyzed: true, analysis: JSON.stringify({ intent: "opt_out" }) }).where(eq(messages.id, msg.id));
    return { leadId: lead.id, messageId: msg.id, duplicate: false, optedOut: true };
  }

  await onCustomerReply(lead.id);
  return { leadId: lead.id, messageId: msg.id, duplicate: false, optedOut: false };
}

const ReplyDraft = z.object({
  reply: z.string().min(1),
  escalate: z.boolean().default(false),
  escalateReason: z.string().default(""),
  capturedName: z.string().default(""),
  capturedEmail: z.string().default(""),
  capturedPhone: z.string().default(""),
});

/**
 * Generates and sends an AI reply to an inbound message when the channel policy allows automatic replies.
 * Returns the text that was sent (or null when a human will respond).
 */
export async function respondToInbound(messageId: string): Promise<string | null> {
  const msg = await db.query.messages.findFirst({ where: eq(messages.id, messageId), with: { lead: { with: { contact: true, company: true } } } });
  if (!msg || !msg.lead) return null;
  const policy = (await getSetting("comms"))[msg.channel as Channel];
  if (!policy?.enabled || !policy.autoReplyInbound) return null;
  const agent = await getAgent(AGENT_KEYS.SDR);
  if (!agent || !can(agent, "comms.draft") || !can(agent, "comms.send")) return null;

  try {
    const history = await db.query.messages.findMany({ where: eq(messages.leadId, msg.lead.id), orderBy: asc(messages.createdAt) });
    const system = await buildSystemPrompt(
      agent,
      `You are replying on ${msg.channel}. Answer routine questions using the approved company information only. Ask for the details needed to recommend a CCTV setup (property type, areas to cover, timeline) and, if missing, a name and a contact number or email. Set escalate=true for complaints, pricing/quotation requests needing a site survey, technical questions you cannot answer from approved information, or anything sensitive; in that case tell the customer a team member will follow up. Never quote prices.`,
    );
    const { data } = await generateJson(
      {
        purpose: "routine_reply",
        agentKey: agent.key,
        agentTier: agent.modelTier,
        system,
        refs: { leadId: msg.lead.id },
        prompt: `Conversation:\n${transcript(history, 16)}\n\nWrite the next MMRA reply (${msg.channel === "EMAIL" ? "under 150 words" : "under 600 characters"}). Also extract any name/email/phone the customer has shared.
Return JSON: {"reply": string, "escalate": boolean, "escalateReason": string, "capturedName": string, "capturedEmail": string, "capturedPhone": string}`,
      },
      ReplyDraft,
    );

    if (msg.lead.contact && (data.capturedEmail || data.capturedPhone || data.capturedName)) {
      const c = msg.lead.contact;
      await db
        .update(clientContacts)
        .set({
          ...(data.capturedName && (c.fullName === "Website visitor" || c.fullName === "Unknown") ? { fullName: data.capturedName } : {}),
          ...(data.capturedEmail && !c.email ? { email: normalizeEmail(data.capturedEmail) } : {}),
          ...(data.capturedPhone && !c.phone ? { phone: normalizePhone(data.capturedPhone) } : {}),
        })
        .where(eq(clientContacts.id, c.id));
    }

    if (data.escalate) {
      await createTask({
        title: `Escalated customer question (${msg.channel})`,
        description: `${data.escalateReason}\n\nCustomer said: ${msg.body}`,
        leadId: msg.lead.id,
        priority: "HIGH",
        createdBy: agent.key,
      });
      await notify("IMPORTANT", "Customer question escalated", `${msg.lead.title}: ${data.escalateReason}`, `/sales/leads/${msg.lead.id}`);
    }

    const res = await queueOutbound({
      leadId: msg.lead.id,
      channel: msg.channel as Channel,
      subject: msg.subject ? `Re: ${msg.subject.replace(/^re:\s*/i, "")}` : "",
      body: data.reply,
      purpose: "REPLY",
      agentKey: agent.key,
    });
    return res.status === "SENT" ? data.reply : null;
  } catch (e) {
    await logExecution({ agentKey: AGENT_KEYS.SDR, action: "conversation.reply", status: "FAILED", detail: errorMessage(e), entityType: "lead", entityId: msg.lead.id });
    return null;
  }
}

const Analysis = z.object({
  intent: z.enum(["interested", "question", "requirements", "not_interested", "no_further_contact", "complaint", "scheduling", "negotiation", "other"]),
  interestLevel: z.enum(["LOW", "MEDIUM", "HIGH", "UNKNOWN"]),
  buyingSignals: z.array(z.string()).default([]),
  needsHuman: z.boolean().default(false),
  summary: z.string().default(""),
});

/** Analyzes unprocessed inbound messages with an economy model and applies the outcome to the CRM. */
export async function analyzeInboundMessages(limit = 20) {
  const pending = await db.query.messages.findMany({
    where: and(eq(messages.direction, "INBOUND"), eq(messages.analyzed, false)),
    orderBy: asc(messages.createdAt),
    limit,
    with: { lead: true },
  });
  const agent = await getAgent(AGENT_KEYS.QUALIFICATION);
  if (!agent || !agent.active) return 0;
  const sales = await getSetting("sales");
  let n = 0;
  for (const m of pending) {
    if (!m.lead) {
      await db.update(messages).set({ analyzed: true }).where(eq(messages.id, m.id));
      continue;
    }
    try {
      const prior = await db.query.messages.findMany({ where: eq(messages.leadId, m.lead.id), orderBy: desc(messages.createdAt), limit: 6 });
      const { data } = await generateJson(
        {
          purpose: "response_analysis",
          agentKey: agent.key,
          agentTier: agent.modelTier,
          system: "You classify customer messages for a CCTV installation company's CRM. Be literal; only use evidence in the text.",
          refs: { leadId: m.lead.id },
          prompt: `Recent conversation (newest last):\n${transcript(prior.reverse(), 6)}\n\nClassify the LAST customer message.
"no_further_contact" = customer asks not to be contacted. "not_interested" = declines the offer.
Return JSON: {"intent": one of [interested, question, requirements, not_interested, no_further_contact, complaint, scheduling, negotiation, other], "interestLevel": "LOW"|"MEDIUM"|"HIGH"|"UNKNOWN", "buyingSignals": string[], "needsHuman": boolean, "summary": string}`,
        },
        Analysis,
      );
      await db.update(messages).set({ analyzed: true, analysis: JSON.stringify(data) }).where(eq(messages.id, m.id));
      await db.update(leads).set({ interestLevel: data.interestLevel }).where(eq(leads.id, m.lead.id));
      await addActivity(m.lead.id, "QUALIFICATION", `Response analysis: ${data.intent} (${data.interestLevel}). ${data.summary}`, { agentKey: agent.key });

      if (data.intent === "no_further_contact") {
        await recordOptOut({ channel: m.channel, address: m.fromAddress, source: "CUSTOMER_REQUEST", reason: data.summary, leadId: m.lead.id, allChannelsForLead: true });
      } else if (data.intent === "not_interested") {
        await cancelAutomatedFollowUps(m.lead.id, "Customer declined");
        await createTask({
          title: "Customer appears to have declined – confirm and close",
          description: `${data.summary}\n\n"${truncate(m.body, 500)}"`,
          leadId: m.lead.id,
          priority: "NORMAL",
          createdBy: agent.key,
        });
      } else if (["interested", "requirements", "scheduling", "negotiation"].includes(data.intent)) {
        if (["NEW_LEAD", "RESEARCHING", "CONTACTED"].includes(m.lead.stage)) {
          await changeStage(m.lead.id, "INTERESTED", { agentKey: agent.key }, "Customer showed interest");
        }
      }
      if (data.needsHuman || data.intent === "complaint") {
        await createTask({ title: `Customer needs a human response (${data.intent})`, description: `${data.summary}\n\n"${truncate(m.body, 500)}"`, leadId: m.lead.id, priority: "HIGH", createdBy: agent.key });
      }
      const scored = await recomputeScore(m.lead.id);
      if (sales.notifyOnStrongInterest && (data.interestLevel === "HIGH" || (scored && scored.score >= sales.strongInterestScore))) {
        await notify("IMPORTANT", "Strong buying interest", `${m.lead.title}: ${data.summary}${data.buyingSignals.length ? ` Signals: ${data.buyingSignals.join(", ")}` : ""}`, `/sales/leads/${m.lead.id}`);
      }
      n++;
    } catch (e) {
      await logExecution({ agentKey: agent.key, action: "conversation.analyze", status: "FAILED", detail: errorMessage(e), entityType: "lead", entityId: m.lead.id });
      break; // provider issue – retry next tick
    }
  }
  return n;
}
