/**
 * AI Marketing Manager – supervises the sales agents: assigns unowned leads, flags stale deals,
 * and writes a concise sales summary for the AI CEO (economy model, only when there is activity).
 */
import { and, desc, eq, gte, inArray, isNull, lt, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { agentExecutions, leads, reports } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent } from "@/lib/agents/registry";
import { generateText } from "@/lib/ai/provider";
import { CLOSED_STAGES, STAGE_LABEL } from "@/lib/constants";
import { getSetting } from "@/lib/settings";
import { createTask } from "@/lib/tasks";
import { money } from "@/lib/util";
import { salesAnalytics } from "./analytics";

const STAGE_OWNER: Record<string, string> = {
  NEW_LEAD: AGENT_KEYS.LEAD_RESEARCH,
  RESEARCHING: AGENT_KEYS.LEAD_RESEARCH,
  CONTACTED: AGENT_KEYS.SDR,
  INTERESTED: AGENT_KEYS.QUALIFICATION,
  QUALIFIED: AGENT_KEYS.QUALIFICATION,
  TECHNICAL_ASSESSMENT: AGENT_KEYS.PROPOSAL,
  PROPOSAL_PREPARATION: AGENT_KEYS.PROPOSAL,
  PROPOSAL_SENT: AGENT_KEYS.FOLLOW_UP,
  NEGOTIATION: AGENT_KEYS.PROPOSAL,
};

export async function runMarketingReview() {
  const agent = await getAgent(AGENT_KEYS.MARKETING_MANAGER);
  if (!agent || !agent.active) return { assigned: 0, stale: 0 };
  const sales = await getSetting("sales");
  let assigned = 0;

  if (can(agent, "leads.update")) {
    const open = await db.query.leads.findMany({ where: notInArray(leads.stage, CLOSED_STAGES) });
    for (const l of open) {
      const owner = STAGE_OWNER[l.stage];
      if (owner && l.assignedAgentKey !== owner) {
        await db.update(leads).set({ assignedAgentKey: owner }).where(eq(leads.id, l.id));
        assigned++;
      }
    }
  }

  const staleBefore = new Date(Date.now() - sales.staleLeadDays * 86_400_000);
  const stale = await db.query.leads.findMany({
    where: and(
      inArray(leads.stage, ["CONTACTED", "INTERESTED", "QUALIFIED", "TECHNICAL_ASSESSMENT", "PROPOSAL_PREPARATION", "NEGOTIATION"]),
      lt(leads.stageChangedAt, staleBefore),
      isNull(leads.nextFollowUpAt),
    ),
    limit: 30,
  });
  if (can(agent, "tasks.create")) {
    for (const l of stale) {
      await createTask({
        title: `Stale lead: no progress in ${STAGE_LABEL[l.stage]} for ${sales.staleLeadDays}+ days`,
        description: "Review the lead and schedule a next step (call, follow-up, or close as lost).",
        leadId: l.id,
        priority: l.priority === "HIGH" ? "HIGH" : "NORMAL",
        createdBy: agent.key,
      });
    }
  }

  // Write a summary only when something happened since the last one (avoid unnecessary AI calls).
  const last = await db.query.reports.findFirst({ where: eq(reports.kind, "SALES_SUMMARY"), orderBy: desc(reports.createdAt) });
  const since = last?.createdAt ?? new Date(0);
  const activity = await db.query.agentExecutions.findMany({ where: and(gte(agentExecutions.createdAt, since), eq(agentExecutions.status, "SUCCESS")), limit: 200 });
  if (can(agent, "reports.create") && activity.length > 0 && Date.now() - since.getTime() > 20 * 60 * 60 * 1000) {
    const a = await salesAnalytics(30);
    const counts: Record<string, number> = {};
    for (const x of activity) counts[x.action] = (counts[x.action] ?? 0) + 1;
    const result = await generateText({
      purpose: "summarization",
      agentKey: agent.key,
      agentTier: agent.modelTier,
      system: await buildSystemPrompt(agent),
      maxTokens: 700,
      prompt: `Last-30-day sales metrics: ${JSON.stringify(a.totals)}; conversion %: ${JSON.stringify(a.conversion)}; approved revenue ${money(a.revenue.approvedRevenue)}, pipeline ${money(a.revenue.pipelineRevenue)}; follow-up response rate ${a.followUps.responseRate.toFixed(1)}%.
Agent activity since last summary: ${JSON.stringify(counts)}.
Stale leads flagged now: ${stale.length}. Leads reassigned: ${assigned}.
Write a sales summary for the AI CEO (max 180 words): highlights, concerns, and 3 next actions. Use only these numbers.`,
    });
    await db.insert(reports).values({ kind: "SALES_SUMMARY", title: `Sales summary – ${new Date().toISOString().slice(0, 10)}`, content: result.text, agentKey: agent.key });
  }
  return { assigned, stale: stale.length };
}
