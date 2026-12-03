import { and, count, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentUsageLogs, approvals, campaigns, leads, messages, proposals } from "@/db/schema";
import { STAGES } from "@/lib/constants";
import { followUpStats } from "./followups";

const POST_CONTACT = ["CONTACTED", "INTERESTED", "QUALIFIED", "TECHNICAL_ASSESSMENT", "PROPOSAL_PREPARATION", "PROPOSAL_SENT", "NEGOTIATION", "AWAITING_OWNER_APPROVAL", "DEAL_APPROVED", "PROJECT_AWAITING_AUTHORIZATION", "PROJECT_ACTIVATED", "WON"];
const POST_QUALIFIED = POST_CONTACT.slice(POST_CONTACT.indexOf("QUALIFIED"));
const APPROVED_DEAL = ["DEAL_APPROVED", "PROJECT_AWAITING_AUTHORIZATION", "PROJECT_ACTIVATED", "WON"];

export async function salesAnalytics(sinceDays?: number) {
  const since = sinceDays ? new Date(Date.now() - sinceDays * 86_400_000) : new Date(0);
  const all = await db.query.leads.findMany({ where: gte(leads.createdAt, since) });
  const ids = all.map((l) => l.id);
  const byStage = Object.fromEntries(STAGES.map((s) => [s.key, 0])) as Record<string, number>;
  for (const l of all) byStage[l.stage] = (byStage[l.stage] ?? 0) + 1;
  const bySource: Record<string, number> = {};
  for (const l of all) bySource[l.source] = (bySource[l.source] ?? 0) + 1;

  // "Contacted" = an outbound message was actually sent, or the lead progressed past contact.
  const contactedRows = ids.length
    ? await db.selectDistinct({ id: messages.leadId }).from(messages).where(and(inArray(messages.leadId, ids), eq(messages.direction, "OUTBOUND"), eq(messages.status, "SENT")))
    : [];
  const contactedSet = new Set(contactedRows.map((r) => r.id));
  for (const l of all) if (POST_CONTACT.includes(l.stage)) contactedSet.add(l.id);

  const qualified = all.filter((l) => POST_QUALIFIED.includes(l.stage) || l.qualifiedAt).length;
  const props = ids.length ? await db.query.proposals.findMany({ where: inArray(proposals.leadId, ids) }) : [];
  const won = all.filter((l) => ["WON", "PROJECT_ACTIVATED"].includes(l.stage));
  const lost = all.filter((l) => l.stage === "LOST");
  const approved = all.filter((l) => APPROVED_DEAL.includes(l.stage));
  const [awaiting] = await db.select({ n: count() }).from(approvals).where(and(eq(approvals.type, "SALES_DEAL"), eq(approvals.status, "PENDING")));

  // Revenue/profit from the latest non-superseded proposal on approved deals (selling price ex VAT).
  const latestByLead = new Map<string, (typeof props)[number]>();
  for (const p of props.filter((p) => p.status !== "SUPERSEDED")) {
    const prev = latestByLead.get(p.leadId);
    if (!prev || p.createdAt > prev.createdAt) latestByLead.set(p.leadId, p);
  }
  const approvedRevenue = approved.reduce((a, l) => a + (latestByLead.get(l.id)?.subtotal ?? 0), 0);
  const approvedProfit = approved.reduce((a, l) => a + (latestByLead.get(l.id)?.grossProfit ?? 0), 0);
  const openPipeline = all.filter((l) => ["PROPOSAL_SENT", "NEGOTIATION", "AWAITING_OWNER_APPROVAL"].includes(l.stage));
  const pipelineRevenue = openPipeline.reduce((a, l) => a + (latestByLead.get(l.id)?.subtotal ?? 0), 0);
  const pipelineProfit = openPipeline.reduce((a, l) => a + (latestByLead.get(l.id)?.grossProfit ?? 0), 0);

  const rate = (a: number, b: number) => (b ? (a / b) * 100 : 0);
  const [ai] = await db
    .select({ cost: sql<number>`coalesce(sum(${agentUsageLogs.cost}),0)`.mapWith(Number), calls: count(), unpriced: sql<number>`sum(case when ${agentUsageLogs.priced} = false then 1 else 0 end)`.mapWith(Number) })
    .from(agentUsageLogs)
    .where(gte(agentUsageLogs.createdAt, since));
  const [salesAi] = await db
    .select({ cost: sql<number>`coalesce(sum(${agentUsageLogs.cost}),0)`.mapWith(Number) })
    .from(agentUsageLogs)
    .where(and(gte(agentUsageLogs.createdAt, since), sql`${agentUsageLogs.agentKey} like 'sales.%'`));

  return {
    totals: {
      leads: all.length,
      contacted: contactedSet.size,
      qualified,
      proposals: props.length,
      proposalsSent: props.filter((p) => p.sentAt).length,
      awaitingApproval: awaiting.n,
      dealsApproved: approved.length,
      won: won.length,
      lost: lost.length,
    },
    conversion: {
      leadToContacted: rate(contactedSet.size, all.length),
      contactedToQualified: rate(qualified, contactedSet.size),
      qualifiedToProposal: rate(new Set(props.map((p) => p.leadId)).size, qualified),
      proposalToWon: rate(won.length, new Set(props.filter((p) => p.sentAt).map((p) => p.leadId)).size),
      winRate: rate(won.length, won.length + lost.length),
    },
    revenue: { approvedRevenue, approvedProfit, pipelineRevenue, pipelineProfit },
    byStage,
    bySource,
    ai: { cost: Number(ai.cost), calls: ai.calls, unpricedCalls: Number(ai.unpriced ?? 0), salesCost: Number(salesAi.cost) },
    followUps: await followUpStats(),
    campaigns: (await db.select({ n: count() }).from(campaigns))[0].n,
  };
}

export async function aiCostPerEntity() {
  const perLead = await db
    .select({ leadId: agentUsageLogs.leadId, title: leads.title, stage: leads.stage, cost: sql<number>`coalesce(sum(${agentUsageLogs.cost}),0)`.mapWith(Number), calls: count() })
    .from(agentUsageLogs)
    .innerJoin(leads, eq(agentUsageLogs.leadId, leads.id))
    .groupBy(agentUsageLogs.leadId, leads.title, leads.stage)
    .orderBy(sql`4 desc`)
    .limit(50);
  const perCampaign = await db
    .select({ campaignId: agentUsageLogs.campaignId, name: campaigns.name, cost: sql<number>`coalesce(sum(${agentUsageLogs.cost}),0)`.mapWith(Number), calls: count() })
    .from(agentUsageLogs)
    .innerJoin(campaigns, eq(agentUsageLogs.campaignId, campaigns.id))
    .groupBy(agentUsageLogs.campaignId, campaigns.name)
    .orderBy(sql`3 desc`);
  const dealStages = ["PROPOSAL_SENT", "NEGOTIATION", "AWAITING_OWNER_APPROVAL", "DEAL_APPROVED", "PROJECT_AWAITING_AUTHORIZATION", "PROJECT_ACTIVATED", "WON"];
  const perDeal = perLead.filter((l) => dealStages.includes(l.stage));
  const perPurpose = await db
    .select({ purpose: agentUsageLogs.purpose, tier: agentUsageLogs.tier, cost: sql<number>`coalesce(sum(${agentUsageLogs.cost}),0)`.mapWith(Number), calls: count(), tokens: sql<number>`coalesce(sum(${agentUsageLogs.inputTokens}+${agentUsageLogs.outputTokens}),0)`.mapWith(Number) })
    .from(agentUsageLogs)
    .groupBy(agentUsageLogs.purpose, agentUsageLogs.tier)
    .orderBy(sql`3 desc`);
  const perAgent = await db
    .select({ agentKey: agentUsageLogs.agentKey, cost: sql<number>`coalesce(sum(${agentUsageLogs.cost}),0)`.mapWith(Number), calls: count() })
    .from(agentUsageLogs)
    .groupBy(agentUsageLogs.agentKey)
    .orderBy(sql`2 desc`);
  return { perLead, perCampaign, perDeal, perPurpose, perAgent };
}
