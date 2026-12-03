/**
 * Outbound communication policy engine.
 * Every customer-facing message (AI or human) goes through `queueOutbound`, which enforces:
 *  do-not-contact, opt-outs, contact-permission basis, channel enablement & configuration,
 *  Messenger 24-hour window, duplicate prevention, daily limits, quiet hours, and approval rules.
 */
import { and, count, desc, eq, gte, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { clientContacts, leads, messages } from "@/db/schema";
import { createApproval } from "@/lib/approvals";
import { addActivity, logExecution } from "@/lib/log";
import { getSetting, inWindow, localClock } from "@/lib/settings";
import { errorMessage, normalizePhone, normalizeText, sha256, truncate } from "@/lib/util";
import { isOptedOut, unsubscribeUrl } from "./optout";
import { sendEmail, sendMessenger, sendSms, transportStatus, type Channel } from "./transports";

export type OutboundResult =
  | { status: "SENT" | "PENDING_APPROVAL" | "FAILED"; messageId: string; reason?: string }
  | { status: "BLOCKED" | "SKIPPED_DUPLICATE" | "DEFERRED"; messageId?: string; reason: string };

export interface OutboundInput {
  leadId: string;
  channel: Channel;
  subject?: string;
  body: string;
  purpose: "INTRODUCTION" | "REPLY" | "FOLLOW_UP" | "PROPOSAL" | "CAMPAIGN" | "GENERAL";
  agentKey?: string;
  userId?: string; // a human sending directly counts as authorization
  campaignId?: string | null;
  followUpId?: string | null;
  proposalId?: string | null;
  /** Already covered by a higher-level approval (proposal send / campaign launch). */
  preApproved?: boolean;
}

const MESSENGER_WINDOW_MS = 24 * 60 * 60 * 1000;

function addressFor(channel: Channel, contact: typeof clientContacts.$inferSelect | null | undefined) {
  if (!contact) return "";
  switch (channel) {
    case "EMAIL":
      return contact.email.trim();
    case "SMS":
      return normalizePhone(contact.phone);
    case "MESSENGER":
      return contact.messengerPsid ?? "";
    case "WEBSITE_CHAT":
      return contact.webChatSession ?? "";
  }
}

export function dedupeHashFor(leadId: string, channel: string, body: string) {
  return sha256(`${leadId}|${channel}|${normalizeText(body)}`);
}

export async function queueOutbound(input: OutboundInput): Promise<OutboundResult> {
  const result = await evaluateAndQueue(input);
  await logExecution({
    agentKey: input.agentKey ?? null,
    action: `comms.outbound.${input.channel.toLowerCase()}`,
    status: result.status === "SENT" || result.status === "PENDING_APPROVAL" ? "SUCCESS" : result.status === "FAILED" ? "FAILED" : result.status === "BLOCKED" ? "BLOCKED" : "SKIPPED",
    detail: `${result.status}${"reason" in result && result.reason ? `: ${result.reason}` : ""}`,
    entityType: "lead",
    entityId: input.leadId,
  });
  return result;
}

async function evaluateAndQueue(input: OutboundInput): Promise<OutboundResult> {
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, input.leadId), with: { contact: true } });
  if (!lead) return { status: "BLOCKED", reason: "Lead not found" };
  if (lead.doNotContact) return { status: "BLOCKED", reason: "Lead is marked do-not-contact" };

  const policies = await getSetting("comms");
  const policy = policies[input.channel];
  if (!policy?.enabled) return { status: "BLOCKED", reason: `${input.channel} channel is disabled in Settings` };
  if (!transportStatus()[input.channel].configured) return { status: "BLOCKED", reason: `${input.channel} is not configured` };

  const to = addressFor(input.channel, lead.contact);
  if (!to) return { status: "BLOCKED", reason: `Lead has no ${input.channel} address` };
  if (await isOptedOut(input.channel, to)) return { status: "BLOCKED", reason: `Recipient opted out of ${input.channel}` };

  // Contact-permission basis
  const perm = lead.contactPermission;
  if (perm === "NONE") return { status: "BLOCKED", reason: "No contact permission recorded for this lead" };
  if (perm === "BUSINESS_CONTACT" && input.channel !== "EMAIL")
    return { status: "BLOCKED", reason: "Published business contacts may only be emailed" };
  if (input.channel === "SMS" && !["INBOUND", "OPTED_IN"].includes(perm))
    return { status: "BLOCKED", reason: "SMS requires inbound contact or recorded opt-in" };
  if (input.channel === "MESSENGER") {
    const lastIn = await db.query.messages.findFirst({
      where: and(eq(messages.leadId, lead.id), eq(messages.channel, "MESSENGER"), eq(messages.direction, "INBOUND")),
      orderBy: desc(messages.createdAt),
    });
    if (!lastIn || Date.now() - lastIn.createdAt.getTime() > MESSENGER_WINDOW_MS)
      return { status: "BLOCKED", reason: "Outside Messenger's 24-hour response window" };
  }
  if (input.purpose === "CAMPAIGN" && !["OPTED_IN", "INBOUND"].includes(perm))
    return { status: "BLOCKED", reason: "Campaign messages require opt-in or prior inbound contact" };

  // Duplicate prevention
  const dedupeHash = dedupeHashFor(lead.id, input.channel, input.body);
  const dup = await db.query.messages.findFirst({
    where: and(eq(messages.dedupeHash, dedupeHash), inArray(messages.status, ["SENT", "PENDING_APPROVAL", "QUEUED"])),
  });
  if (dup) return { status: "SKIPPED_DUPLICATE", messageId: dup.id, reason: "Identical message already sent or pending" };
  if (input.followUpId) {
    const already = await db.query.messages.findFirst({
      where: and(eq(messages.followUpId, input.followUpId), inArray(messages.status, ["SENT", "PENDING_APPROVAL", "QUEUED"])),
    });
    if (already) return { status: "SKIPPED_DUPLICATE", messageId: already.id, reason: "Follow-up already has a message" };
  }

  // Daily limits & quiet hours apply to automated sending
  const automated = !input.userId;
  if (automated) {
    const company = await getSetting("company");
    const { minutes } = localClock(company.timezone);
    if (input.purpose !== "REPLY" && inWindow(minutes, policy.quietStart, policy.quietEnd))
      return { status: "DEFERRED", reason: "Quiet hours" };
    if (policy.dailyLimit > 0) {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const [{ n }] = await db
        .select({ n: count() })
        .from(messages)
        .where(
          and(
            eq(messages.channel, input.channel),
            eq(messages.direction, "OUTBOUND"),
            eq(messages.status, "SENT"),
            gte(messages.sentAt, startOfDay),
          ),
        );
      if (n >= policy.dailyLimit) return { status: "DEFERRED", reason: "Daily channel limit reached" };
    }
  }

  // Compose compliance footers
  let body = input.body.trim();
  if (input.channel === "EMAIL") {
    const company = await getSetting("company");
    const url = unsubscribeUrl(to, lead.id);
    const footer = `\n\n—\n${company.name}${company.address ? `, ${company.address}` : ""}\nTo stop receiving these emails: ${url}`;
    body = `${body}${footer}`;
  }
  if (input.channel === "SMS") {
    const prior = await db.query.messages.findFirst({
      where: and(eq(messages.leadId, lead.id), eq(messages.channel, "SMS"), eq(messages.direction, "OUTBOUND"), eq(messages.status, "SENT")),
    });
    if (!prior || input.purpose === "CAMPAIGN") body = `${body}\nReply STOP to opt out.`;
  }

  // Approval rules
  let needsApproval = false;
  if (!input.userId && !input.preApproved) {
    if (policy.approvalMode === "ALWAYS") needsApproval = true;
    else if (policy.approvalMode === "FIRST_CONTACT") {
      const anySent = await db.query.messages.findFirst({
        where: and(eq(messages.leadId, lead.id), eq(messages.direction, "OUTBOUND"), eq(messages.status, "SENT")),
      });
      needsApproval = !anySent;
    }
  }

  const [msg] = await db
    .insert(messages)
    .values({
      leadId: lead.id,
      channel: input.channel,
      direction: "OUTBOUND",
      status: needsApproval ? "PENDING_APPROVAL" : "QUEUED",
      toAddress: to,
      subject: input.subject ?? "",
      body,
      purpose: input.purpose,
      agentKey: input.agentKey ?? null,
      campaignId: input.campaignId ?? null,
      followUpId: input.followUpId ?? null,
      proposalId: input.proposalId ?? null,
      dedupeHash,
    })
    .returning();

  if (needsApproval) {
    await createApproval({
      type: "OUTBOUND_MESSAGE",
      title: `${input.channel} to ${lead.contact?.fullName ?? lead.title}: ${input.subject || truncate(input.body, 60)}`,
      summary: `Purpose: ${input.purpose}. Drafted by ${input.agentKey ?? "staff"}.`,
      payload: { channel: input.channel, to, subject: input.subject ?? "", body, purpose: input.purpose, leadTitle: lead.title },
      entityType: "message",
      entityId: msg.id,
      leadId: lead.id,
      requestedBy: input.agentKey ?? "staff",
    });
    return { status: "PENDING_APPROVAL", messageId: msg.id };
  }

  return dispatchMessage(msg.id);
}

/** Sends a QUEUED/approved message through its real transport. */
export async function dispatchMessage(messageId: string): Promise<OutboundResult> {
  const msg = await db.query.messages.findFirst({ where: eq(messages.id, messageId), with: { lead: true } });
  if (!msg) return { status: "BLOCKED", reason: "Message not found" };
  if (msg.status === "SENT") return { status: "SENT", messageId };
  if (msg.lead?.doNotContact || (await isOptedOut(msg.channel, msg.toAddress))) {
    await db.update(messages).set({ status: "BLOCKED", error: "Recipient opted out before sending" }).where(eq(messages.id, messageId));
    return { status: "BLOCKED", messageId, reason: "Recipient opted out before sending" };
  }

  try {
    let externalId = "";
    switch (msg.channel) {
      case "EMAIL": {
        externalId = await sendEmail(msg.toAddress, msg.subject || "MMRA IT Solutions", msg.body, undefined, {
          "List-Unsubscribe": `<${unsubscribeUrl(msg.toAddress, msg.leadId)}>`,
        });
        break;
      }
      case "SMS":
        externalId = await sendSms(msg.toAddress, msg.body);
        break;
      case "MESSENGER":
        externalId = await sendMessenger(msg.toAddress, msg.body);
        break;
      case "WEBSITE_CHAT":
        externalId = "webchat"; // delivered when the visitor's widget polls the conversation
        break;
      default:
        throw new Error(`Unsupported channel ${msg.channel}`);
    }
    const now = new Date();
    await db.update(messages).set({ status: "SENT", sentAt: now, externalId }).where(eq(messages.id, messageId));

    if (msg.leadId && msg.lead) {
      const updates: Partial<typeof leads.$inferInsert> = { lastContactAt: now };
      if (["NEW_LEAD", "RESEARCHING"].includes(msg.lead.stage)) {
        updates.stage = "CONTACTED";
        updates.stageChangedAt = now;
      }
      await db.update(leads).set(updates).where(eq(leads.id, msg.leadId));
      await addActivity(msg.leadId, "COMMUNICATION", `${msg.channel} sent (${msg.purpose})${msg.subject ? `: ${msg.subject}` : ""}`, {
        agentKey: msg.agentKey ?? undefined,
      });
      // Schedule the next no-response follow-up for prospecting messages.
      if (["INTRODUCTION", "FOLLOW_UP"].includes(msg.purpose)) {
        const { scheduleNoResponseFollowUp } = await import("@/lib/sales/followups");
        await scheduleNoResponseFollowUp(msg.leadId, msg.channel, msg.followUpId);
      }
    }
    return { status: "SENT", messageId };
  } catch (e) {
    await db.update(messages).set({ status: "FAILED", error: errorMessage(e) }).where(eq(messages.id, messageId));
    return { status: "FAILED", messageId, reason: errorMessage(e) };
  }
}

/** Number of outbound messages already sent to a lead, excluding a given message. */
export async function sentCount(leadId: string, excludeId?: string) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(messages)
    .where(
      and(
        eq(messages.leadId, leadId),
        eq(messages.direction, "OUTBOUND"),
        eq(messages.status, "SENT"),
        excludeId ? ne(messages.id, excludeId) : undefined,
      ),
    );
  return n;
}
