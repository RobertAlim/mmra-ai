/**
 * Digital Marketing Agent – campaign content, launch approval, real publishing/sending, and
 * performance computed only from real records (messages, attributed leads, proposals, won deals).
 */
import { and, count, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { agentUsageLogs, campaigns, clientContacts, leads, messages, proposals } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent } from "@/lib/agents/registry";
import { generateJson } from "@/lib/ai/provider";
import { createApproval } from "@/lib/approvals";
import { queueOutbound } from "@/lib/comms/outbound";
import { publishFacebookPost } from "@/lib/comms/transports";
import { logExecution } from "@/lib/log";
import { appUrl, errorMessage, parseJson } from "@/lib/util";

export const CampaignContent = z.object({
  headline: z.string(),
  facebookPost: z.string().default(""),
  emailSubject: z.string().default(""),
  emailBody: z.string().default(""),
  smsText: z.string().default(""),
  websiteBlurb: z.string().default(""),
  callToAction: z.string().default(""),
  notes: z.string().default(""),
});
export type CampaignContentT = z.infer<typeof CampaignContent>;

export function campaignLink(code: string) {
  return `${appUrl()}/inquiry?c=${encodeURIComponent(code)}`;
}

export async function generateCampaignContent(campaignId: string, brief: string) {
  const agent = await getAgent(AGENT_KEYS.DIGITAL_MARKETING);
  if (!agent || !can(agent, "campaigns.create")) throw new Error("Digital Marketing Agent is inactive or lacks permission");
  const c = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  if (!c) throw new Error("Campaign not found");
  const { data } = await generateJson(
    {
      purpose: "campaign_content",
      agentKey: agent.key,
      agentTier: agent.modelTier,
      system: await buildSystemPrompt(agent),
      refs: { campaignId },
      maxTokens: 1800,
      prompt: `Campaign: ${c.name}
Objective: ${c.objective || "(not specified)"}
Primary channel: ${c.channel}
Audience: ${c.audience || "(not specified)"}
Brief from the owner/manager: ${brief || "(none)"}
Inquiry link to use as call to action: ${campaignLink(c.code)}

Create content for the primary channel (and short variants for others). No prices unless provided above. No fake testimonials or statistics.
Return JSON: {"headline": string, "facebookPost": string, "emailSubject": string, "emailBody": string, "smsText": string (max 300 chars), "websiteBlurb": string, "callToAction": string, "notes": string}`,
    },
    CampaignContent,
  );
  await db.update(campaigns).set({ content: JSON.stringify(data) }).where(eq(campaigns.id, campaignId));
  return data;
}

/** Eligible audience for direct campaigns: opted-in or inbound contacts with an address, not opted out. */
export async function campaignAudience(channel: string) {
  const rows = await db
    .select({ leadId: leads.id, email: clientContacts.email, phone: clientContacts.phone })
    .from(leads)
    .innerJoin(clientContacts, eq(leads.contactId, clientContacts.id))
    .where(and(eq(leads.doNotContact, false), inArray(leads.contactPermission, ["OPTED_IN", "INBOUND"]), inArray(leads.stage, ["NEW_LEAD", "RESEARCHING", "CONTACTED", "INTERESTED", "QUALIFIED", "WON", "LOST"])));
  return rows.filter((r) => (channel === "EMAIL" ? !!r.email : channel === "SMS" ? !!r.phone : false));
}

export async function requestCampaignLaunch(campaignId: string, by: string) {
  const c = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  if (!c) throw new Error("Campaign not found");
  if (c.status !== "DRAFT") throw new Error("Only draft campaigns can be submitted");
  const content = parseJson<CampaignContentT | null>(c.content, null);
  if (!content) throw new Error("Generate or write campaign content first");
  const audience = ["EMAIL", "SMS"].includes(c.channel) ? await campaignAudience(c.channel) : [];
  await db.update(campaigns).set({ status: "PENDING_APPROVAL" }).where(eq(campaigns.id, c.id));
  await createApproval({
    type: "CAMPAIGN_LAUNCH",
    title: `Launch campaign "${c.name}" (${c.channel})`,
    summary: ["EMAIL", "SMS"].includes(c.channel) ? `${audience.length} eligible recipients (opted-in/inbound only)` : "Publishes to the configured channel",
    payload: { channel: c.channel, content, audienceCount: audience.length, link: campaignLink(c.code) },
    entityType: "campaign",
    entityId: c.id,
    requestedBy: by,
  });
}

export async function launchCampaign(campaignId: string) {
  const c = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  if (!c) throw new Error("Campaign not found");
  const content = parseJson<CampaignContentT | null>(c.content, null);
  if (!content) throw new Error("Campaign has no content");
  const link = campaignLink(c.code);
  let detail = "";
  if (c.channel === "FACEBOOK_POST") {
    const postId = await publishFacebookPost(`${content.facebookPost || content.headline}\n\n${content.callToAction} ${link}`.trim(), link);
    await db.update(campaigns).set({ externalPostId: postId }).where(eq(campaigns.id, c.id));
    detail = `Facebook post ${postId}`;
  } else if (c.channel === "EMAIL" || c.channel === "SMS") {
    const audience = await campaignAudience(c.channel);
    let sent = 0;
    let blocked = 0;
    for (const a of audience) {
      const res = await queueOutbound({
        leadId: a.leadId,
        channel: c.channel,
        subject: content.emailSubject || content.headline,
        body: c.channel === "EMAIL" ? `${content.emailBody}\n\n${content.callToAction} ${link}` : `${content.smsText} ${link}`,
        purpose: "CAMPAIGN",
        agentKey: AGENT_KEYS.DIGITAL_MARKETING,
        campaignId: c.id,
        preApproved: true,
      });
      if (res.status === "SENT") sent++;
      else blocked++;
    }
    detail = `${sent} sent, ${blocked} not sent (policy/opt-out/limits)`;
  } else {
    detail = "Campaign active – inquiries via the campaign link are attributed automatically";
  }
  await db.update(campaigns).set({ status: "ACTIVE", startAt: c.startAt ?? new Date() }).where(eq(campaigns.id, c.id));
  await logExecution({ agentKey: AGENT_KEYS.DIGITAL_MARKETING, action: "campaign.launch", status: "SUCCESS", entityType: "campaign", entityId: c.id, detail });
  return detail;
}

export async function campaignPerformance() {
  const all = await db.query.campaigns.findMany();
  const out = [];
  for (const c of all) {
    const [sent] = await db.select({ n: count() }).from(messages).where(and(eq(messages.campaignId, c.id), eq(messages.direction, "OUTBOUND"), eq(messages.status, "SENT")));
    const attributed = await db.query.leads.findMany({ where: eq(leads.campaignId, c.id) });
    const ids = attributed.map((l) => l.id);
    const qualified = attributed.filter((l) => !["NEW_LEAD", "RESEARCHING", "CONTACTED", "LOST", "DISQUALIFIED"].includes(l.stage)).length;
    const won = attributed.filter((l) => ["WON", "PROJECT_ACTIVATED"].includes(l.stage));
    const props = ids.length ? await db.select({ n: count() }).from(proposals).where(inArray(proposals.leadId, ids)) : [{ n: 0 }];
    const wonValue = won.reduce((a, l) => a + (l.estimatedValue ?? 0), 0);
    const [ai] = await db.select({ cost: sql<number>`coalesce(sum(${agentUsageLogs.cost}),0)`.mapWith(Number) }).from(agentUsageLogs).where(eq(agentUsageLogs.campaignId, c.id));
    out.push({
      campaign: c,
      messagesSent: sent.n,
      leads: attributed.length,
      qualified,
      proposals: props[0].n,
      won: won.length,
      wonValue,
      aiCost: Number(ai.cost),
      costPerLead: c.spend && attributed.length ? c.spend / attributed.length : null,
    });
  }
  return out;
}

export async function safeLaunch(campaignId: string) {
  try {
    return await launchCampaign(campaignId);
  } catch (e) {
    await db.update(campaigns).set({ status: "DRAFT" }).where(eq(campaigns.id, campaignId));
    await logExecution({ agentKey: AGENT_KEYS.DIGITAL_MARKETING, action: "campaign.launch", status: "FAILED", entityType: "campaign", entityId: campaignId, detail: errorMessage(e) });
    throw e;
  }
}
