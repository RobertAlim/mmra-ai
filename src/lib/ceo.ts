/**
 * AI CEO – daily executive briefing across the CCTV Department and the Sales & Marketing Department.
 */
import { and, count, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import { approvals, projects, reports, tasks } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent } from "@/lib/agents/registry";
import { generateText, monthToDateAiSpend } from "@/lib/ai/provider";
import { notify } from "@/lib/log";
import { salesAnalytics } from "@/lib/sales/analytics";
import { money } from "@/lib/util";

export async function runCeoBriefing(force = false) {
  const agent = await getAgent(AGENT_KEYS.CEO);
  if (!agent || !can(agent, "reports.create")) throw new Error("AI CEO is inactive or lacks permission");
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  if (!force) {
    const today = await db.query.reports.findFirst({ where: and(eq(reports.kind, "CEO_BRIEFING"), gte(reports.createdAt, startOfDay)) });
    if (today) return today;
  }
  const a = await salesAnalytics(30);
  const pending = await db.select({ type: approvals.type, n: count() }).from(approvals).where(eq(approvals.status, "PENDING")).groupBy(approvals.type);
  const activeProjects = await db.query.projects.findMany({ where: inArray(projects.status, ["IN_PROGRESS", "AWAITING_AUTHORIZATION", "PROPOSAL", "QUOTATION", "TECHNICAL_DESIGN", "SITE_INSPECTION", "PLANNING"]) });
  const [openTasks] = await db.select({ n: count() }).from(tasks).where(eq(tasks.status, "OPEN"));
  const lastSales = await db.query.reports.findFirst({ where: eq(reports.kind, "SALES_SUMMARY"), orderBy: desc(reports.createdAt) });
  const aiSpend = await monthToDateAiSpend();

  const result = await generateText({
    purpose: "ceo_briefing",
    agentKey: agent.key,
    agentTier: agent.modelTier,
    system: await buildSystemPrompt(agent),
    maxTokens: 900,
    prompt: `DATA (use only these figures):
Sales (30 days): ${JSON.stringify(a.totals)}
Conversion %: ${JSON.stringify(Object.fromEntries(Object.entries(a.conversion).map(([k, v]) => [k, Number(v.toFixed(1))])))}
Approved deal revenue (ex VAT): ${money(a.revenue.approvedRevenue)}; expected gross profit: ${money(a.revenue.approvedProfit)}
Open pipeline (proposal sent → awaiting approval): ${money(a.revenue.pipelineRevenue)} revenue, ${money(a.revenue.pipelineProfit)} GP
Pending approvals: ${JSON.stringify(pending)}
Open CCTV projects: ${activeProjects.map((p) => `${p.code} ${p.name} [${p.status}]${p.contractValue ? ` (${money(p.contractValue)})` : ""}`).join("; ") || "none"}
Open tasks: ${openTasks.n}
AI spend month-to-date: ${aiSpend.toFixed(2)}
Latest Marketing Manager summary: ${lastSales?.content.slice(0, 1200) ?? "none"}

Write today's executive briefing for the owner (max 250 words): Headline · Sales · CCTV projects · Decisions waiting for you · Top 3 recommended actions.`,
  });
  const [row] = await db.insert(reports).values({ kind: "CEO_BRIEFING", title: `Executive briefing – ${new Date().toISOString().slice(0, 10)}`, content: result.text, agentKey: agent.key }).returning();
  await notify("INFO", "AI CEO briefing ready", row.title, "/");
  return row;
}
