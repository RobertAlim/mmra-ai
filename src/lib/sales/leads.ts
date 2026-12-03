import { and, count, desc, eq, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { clients, clientContacts, leads, messages } from "@/db/schema";
import { CLOSED_STAGES, CONTROLLED_STAGES, MANUAL_STAGES, STAGE_LABEL, type StageKey } from "@/lib/constants";
import { addActivity, logExecution } from "@/lib/log";
import { normalizeEmail, normalizePhone, parseJson } from "@/lib/util";

export interface NewLeadInput {
  title?: string;
  companyName?: string;
  industry?: string;
  website?: string;
  address?: string;
  city?: string;
  contactName: string;
  position?: string;
  email?: string;
  phone?: string;
  messengerPsid?: string;
  webChatSession?: string;
  source: string;
  sourceDetail?: string;
  contactPermission: string;
  permissionEvidence?: string;
  requirementsNote?: string;
  estimatedValue?: number | null;
  campaignId?: string | null;
  createdBy: { agentKey?: string; userId?: string };
}

/** Finds an existing contact by any identity (email/phone/psid/chat session) to avoid duplicate CRM records. */
export async function findContact(identity: { email?: string; phone?: string; messengerPsid?: string; webChatSession?: string }) {
  if (identity.messengerPsid) {
    const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.messengerPsid, identity.messengerPsid) });
    if (c) return c;
  }
  if (identity.webChatSession) {
    const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.webChatSession, identity.webChatSession) });
    if (c) return c;
  }
  if (identity.email) {
    const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.email, normalizeEmail(identity.email)) });
    if (c) return c;
  }
  if (identity.phone) {
    const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.phone, normalizePhone(identity.phone)) });
    if (c) return c;
  }
  return null;
}

export async function openLeadForContact(contactId: string) {
  return db.query.leads.findFirst({
    where: and(eq(leads.contactId, contactId), notInArray(leads.stage, CLOSED_STAGES)),
    orderBy: desc(leads.createdAt),
  });
}

export async function createLead(input: NewLeadInput) {
  const existingContact = await findContact(input);
  if (existingContact) {
    const open = await openLeadForContact(existingContact.id);
    if (open) return { lead: open, duplicate: true as const };
  }

  let clientId: string | null = existingContact?.clientId ?? null;
  if (!clientId && input.companyName?.trim()) {
    const [co] = await db
      .insert(clients)
      .values({
        name: input.companyName.trim(),
        industry: input.industry ?? "",
        website: input.website ?? "",
        address: input.address ?? "",
        city: input.city ?? "",
      })
      .returning();
    clientId = co.id;
  }

  let contactId = existingContact?.id ?? null;
  if (!contactId) {
    const [ct] = await db
      .insert(clientContacts)
      .values({
        clientId,
        fullName: input.contactName.trim() || "Unknown",
        position: input.position ?? "",
        email: input.email ? normalizeEmail(input.email) : "",
        phone: input.phone ? normalizePhone(input.phone) : "",
        messengerPsid: input.messengerPsid ?? null,
        webChatSession: input.webChatSession ?? null,
      })
      .returning();
    contactId = ct.id;
  }

  const title = input.title?.trim() || `${input.companyName?.trim() || input.contactName.trim() || "New prospect"} – CCTV`;
  const [lead] = await db
    .insert(leads)
    .values({
      title,
      clientId,
      contactId,
      source: input.source,
      sourceDetail: input.sourceDetail ?? "",
      contactPermission: input.contactPermission,
      permissionEvidence: input.permissionEvidence ?? "",
      requirementsSummary: input.requirementsNote ?? "",
      estimatedValue: input.estimatedValue ?? null,
      campaignId: input.campaignId ?? null,
      ownerUserId: input.createdBy.userId ?? null,
    })
    .returning();

  await addActivity(lead.id, "SYSTEM", `Lead registered from ${input.source}${input.sourceDetail ? ` (${input.sourceDetail})` : ""}. Contact basis: ${input.contactPermission}.`, input.createdBy);
  await logExecution({ agentKey: input.createdBy.agentKey, action: "lead.created", status: "SUCCESS", entityType: "lead", entityId: lead.id, detail: title });
  return { lead, duplicate: false as const };
}

/**
 * Changes a lead's stage. Controlled stages (deal approval, project activation, won) can only be
 * set by the approval workflow (pass `system: true`).
 */
export async function changeStage(
  leadId: string,
  stage: StageKey,
  by: { agentKey?: string; userId?: string; system?: boolean },
  note?: string,
) {
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead) throw new Error("Lead not found");
  if (lead.stage === stage) return lead;
  if (!by.system) {
    if (!MANUAL_STAGES.includes(stage))
      throw new Error(`"${STAGE_LABEL[stage]}" is set by the approval workflow and cannot be chosen manually.`);
    if (CONTROLLED_STAGES.includes(lead.stage as StageKey) && !["LOST", "NEGOTIATION"].includes(stage))
      throw new Error(`Lead is in "${STAGE_LABEL[lead.stage]}" which is controlled by the approval workflow.`);
    if (["PROJECT_ACTIVATED", "WON"].includes(lead.stage))
      throw new Error("Activated/won deals cannot be moved back in the pipeline.");
  }
  const [updated] = await db
    .update(leads)
    .set({
      stage,
      stageChangedAt: new Date(),
      ...(stage === "LOST" || stage === "DISQUALIFIED" ? { lostReason: note ?? lead.lostReason } : {}),
      ...(stage === "WON" ? { wonAt: new Date() } : {}),
    })
    .where(eq(leads.id, leadId))
    .returning();
  await addActivity(leadId, "STAGE_CHANGE", `${STAGE_LABEL[lead.stage]} → ${STAGE_LABEL[stage]}${note ? ` — ${note}` : ""}`, by);
  if (CLOSED_STAGES.includes(stage)) {
    const { cancelAutomatedFollowUps } = await import("@/lib/comms/optout");
    await cancelAutomatedFollowUps(leadId, `Lead moved to ${STAGE_LABEL[stage]}`);
  }
  return updated;
}

type QualLevel = "strong" | "some" | "none" | "unknown";
const levelScore = (l: QualLevel | undefined, max: number) =>
  l === "strong" ? max : l === "some" ? Math.round(max * 0.55) : l === "none" ? 0 : Math.round(max * 0.2);

/** Deterministic lead score (0–100) from qualification evidence and real engagement. */
export async function recomputeScore(leadId: string) {
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead) return null;
  const q = parseJson<{ need?: QualLevel; budget?: QualLevel; authority?: QualLevel; timeline?: QualLevel }>(lead.qualification, {});
  const [{ replies }] = await db
    .select({ replies: count() })
    .from(messages)
    .where(and(eq(messages.leadId, leadId), eq(messages.direction, "INBOUND")));
  const engagement = replies === 0 ? 0 : replies === 1 ? 8 : replies === 2 ? 13 : 17;
  const recency = lead.lastInboundAt && Date.now() - lead.lastInboundAt.getTime() < 7 * 86_400_000 ? 3 : 0;
  const sourceBonus = ["REFERRAL", "WEBSITE", "WEBSITE_CHAT", "FACEBOOK", "EMAIL", "SMS"].includes(lead.source) ? 5 : 0;
  const breakdown = {
    need: levelScore(q.need, 25),
    budget: levelScore(q.budget, 15),
    authority: levelScore(q.authority, 15),
    timeline: levelScore(q.timeline, 15),
    engagement: engagement + recency,
    source: sourceBonus,
  };
  const score = Math.min(100, Object.values(breakdown).reduce((a, b) => a + b, 0));
  const priority = score >= 70 ? "HIGH" : score >= 40 ? "MEDIUM" : "LOW";
  await db.update(leads).set({ score, priority, scoreBreakdown: JSON.stringify(breakdown) }).where(eq(leads.id, leadId));
  return { score, priority, breakdown };
}

export async function getLeadFull(leadId: string) {
  return db.query.leads.findFirst({
    where: eq(leads.id, leadId),
    with: {
      company: true,
      contact: true,
      campaign: true,
      activities: { orderBy: (a, { desc }) => [desc(a.createdAt)], limit: 100 },
      messages: { orderBy: (m, { asc }) => [asc(m.createdAt)] },
      followUps: { orderBy: (f, { desc }) => [desc(f.dueAt)] },
      proposals: { orderBy: (p, { desc }) => [desc(p.createdAt)] },
      handoffs: { orderBy: (h, { desc }) => [desc(h.createdAt)] },
    },
  });
}

export type LeadFull = NonNullable<Awaited<ReturnType<typeof getLeadFull>>>;

/** Compact conversation transcript for AI prompts (keeps tokens low). */
export function transcript(msgs: { direction: string; channel: string; body: string; createdAt: Date; status: string }[], max = 12) {
  return msgs
    .filter((m) => m.direction === "INBOUND" || m.status === "SENT")
    .slice(-max)
    .map((m) => `[${m.createdAt.toISOString().slice(0, 16)}] ${m.direction === "INBOUND" ? "CUSTOMER" : "MMRA"} (${m.channel}): ${m.body.slice(0, 1200)}`)
    .join("\n");
}

/** Soft-delete a lead (spam, duplicates, test entries). Leads tied to an authorized project cannot be archived. */
export async function archiveLead(leadId: string, by: { userId: string; email: string }, reason: string) {
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead || lead.deletedAt) throw new Error("Lead not found");
  if (!reason.trim()) throw new Error("Give a reason for archiving");
  if (["AWAITING_OWNER_APPROVAL", "DEAL_APPROVED", "PROJECT_AWAITING_AUTHORIZATION", "PROJECT_ACTIVATED", "WON"].includes(lead.stage))
    throw new Error("Leads in the approval / project stages cannot be archived");
  const { cancelAutomatedFollowUps } = await import("@/lib/comms/optout");
  await cancelAutomatedFollowUps(leadId, "Lead archived");
  await db.update(leads).set({ deletedAt: new Date() }).where(eq(leads.id, leadId));
  await addActivity(leadId, "SYSTEM", `Lead archived: ${reason}`, { userId: by.userId });
  const { audit } = await import("@/lib/security");
  await audit({ actorType: "USER", actorId: by.userId, actorLabel: by.email, action: "lead.archive", entityType: "lead", entityId: leadId, detail: { reason } });
}

export async function restoreLead(leadId: string, by: { userId: string; email: string }) {
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead || !lead.deletedAt) throw new Error("Lead is not archived");
  await db.update(leads).set({ deletedAt: null }).where(eq(leads.id, leadId));
  await addActivity(leadId, "SYSTEM", "Lead restored", { userId: by.userId });
  const { audit } = await import("@/lib/security");
  await audit({ actorType: "USER", actorId: by.userId, actorLabel: by.email, action: "lead.restore", entityType: "lead", entityId: leadId });
}
