/**
 * Scheduling engine. `tick()` is called every minute by the worker (npm run worker) or by the
 * HTTP trigger /api/cron. It:
 *  1. analyzes new inbound customer messages (economy model),
 *  2. runs each scheduled agent whose next run is due and which is inside its working hours.
 * A DB lease prevents overlapping ticks across processes.
 */
import { and, eq, lte } from "drizzle-orm";
import { db } from "@/db";
import { aiAgents, systemSettings, type AiAgent } from "@/db/schema";
import { AGENT_KEYS, withinWorkingHours } from "@/lib/agents/registry";
import { processTaskQueue } from "@/lib/agents/tasks";
import "@/lib/technical/service"; // registers the TECHNICAL_ANALYSIS task handler
import "@/lib/quotations/service"; // registers the QUOTATION_PREP task handler
import "@/lib/proposals/service"; // registers the PROPOSAL_PREP task handler
import { AiBudgetExceededError, AiNotConfiguredError, aiConfigured } from "@/lib/ai/provider";
import { runProjectPlanning } from "@/lib/cctv/projects";
import { runCeoBriefing } from "@/lib/ceo";
import { logExecution, notify } from "@/lib/log";
import { analyzeInboundMessages } from "@/lib/sales/conversations";
import { runDueFollowUps } from "@/lib/sales/followups";
import { runMarketingReview } from "@/lib/sales/manager";
import { runOutreachBatch, runRequirementQuestions } from "@/lib/sales/outreach";
import { runQualificationBatch } from "@/lib/sales/qualification";
import { runLeadResearchBatch } from "@/lib/sales/research";
import { errorMessage } from "@/lib/util";

const LEASE_KEY = "scheduler.lease";
const LEASE_MS = 9 * 60 * 1000;

type Runner = (agent: AiAgent) => Promise<string>;

const RUNNERS: Record<string, Runner> = {
  [AGENT_KEYS.CEO]: async () => (await runCeoBriefing()).title,
  [AGENT_KEYS.MARKETING_MANAGER]: async () => {
    const r = await runMarketingReview();
    return `${r.assigned} lead(s) reassigned, ${r.stale} stale lead(s) flagged`;
  },
  [AGENT_KEYS.LEAD_RESEARCH]: async (a) => `${await runLeadResearchBatch(a.batchSize)} lead(s) researched`,
  [AGENT_KEYS.SDR]: async (a) => {
    const intro = await runOutreachBatch(a.batchSize);
    const q = await runRequirementQuestions(a.batchSize);
    return `${intro} introduction(s), ${q} requirement question(s)`;
  },
  [AGENT_KEYS.QUALIFICATION]: async (a) => `${await runQualificationBatch(a.batchSize)} lead(s) qualified`,
  // Phase 7: the Proposal Agent works from approved quotations via the task queue (PROPOSAL_PREP); the legacy lead batch is retired.
  [AGENT_KEYS.PROPOSAL]: async () => "proposals are drafted from approved quotations (task queue)",
  [AGENT_KEYS.FOLLOW_UP]: async (a) => `${await runDueFollowUps(a.batchSize)} follow-up(s) processed`,
  [AGENT_KEYS.PROJECT_MANAGER]: async () => `${await runProjectPlanning()} project plan(s) written`,
};

async function acquireLease() {
  const now = Date.now();
  const row = await db.query.systemSettings.findFirst({ where: eq(systemSettings.key, LEASE_KEY) });
  if (row && Number(JSON.parse(row.value)) > now) return false;
  await db
    .insert(systemSettings)
    .values({ key: LEASE_KEY, value: String(now + LEASE_MS) })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value: String(now + LEASE_MS) } });
  return true;
}

async function releaseLease() {
  await db.insert(systemSettings).values({ key: LEASE_KEY, value: "0" }).onConflictDoUpdate({ target: systemSettings.key, set: { value: "0" } });
}

export async function runAgentNow(agent: AiAgent) {
  const runner = RUNNERS[agent.key];
  if (!runner) throw new Error(`${agent.name} has no scheduled routine; it works on demand.`);
  const started = Date.now();
  try {
    const detail = await runner(agent);
    await logExecution({ agentKey: agent.key, action: "agent.run", status: "SUCCESS", detail, durationMs: Date.now() - started });
    await db.update(aiAgents).set({ lastStatus: "SUCCESS" }).where(eq(aiAgents.id, agent.id));
    return detail;
  } catch (e) {
    const blocked = e instanceof AiNotConfiguredError || e instanceof AiBudgetExceededError;
    await logExecution({ agentKey: agent.key, action: "agent.run", status: blocked ? "BLOCKED" : "FAILED", detail: errorMessage(e), durationMs: Date.now() - started });
    await db.update(aiAgents).set({ lastStatus: blocked ? "BLOCKED" : "FAILED" }).where(eq(aiAgents.id, agent.id));
    await notify("URGENT", `Agent execution failed: ${agent.name}`, errorMessage(e), `/workforce/${agent.id}`);
    throw e;
  } finally {
    const now = new Date();
    await db
      .update(aiAgents)
      .set({ lastRunAt: now, nextRunAt: new Date(now.getTime() + agent.runEveryMinutes * 60_000) })
      .where(eq(aiAgents.id, agent.id));
  }
}

export async function tick() {
  if (!(await acquireLease())) return { skipped: "another tick is running" };
  const summary: Record<string, string> = {};
  try {
    // Queued agent work (e.g. technical analyses) runs even without AI: deterministic parts still complete.
    try {
      const done = await processTaskQueue(3);
      if (done.length) summary.tasks = done.map((d) => `${d.status.toLowerCase()}: ${d.detail}`).join(" | ");
    } catch (e) {
      summary.tasks = `error: ${errorMessage(e)}`;
    }
    if (!aiConfigured()) {
      summary.ai = "AI provider not configured – agents idle";
      return summary;
    }
    try {
      summary.analysis = `${await analyzeInboundMessages(20)} message(s) analyzed`;
    } catch (e) {
      summary.analysis = `error: ${errorMessage(e)}`;
    }

    const due = await db.query.aiAgents.findMany({
      where: and(eq(aiAgents.active, true), eq(aiAgents.scheduleEnabled, true), lte(aiAgents.nextRunAt, new Date())),
    });
    for (const agent of due) {
      if (!(await withinWorkingHours(agent))) {
        await db.update(aiAgents).set({ nextRunAt: new Date(Date.now() + 15 * 60_000) }).where(eq(aiAgents.id, agent.id));
        continue;
      }
      try {
        summary[agent.key] = await runAgentNow(agent);
      } catch (e) {
        summary[agent.key] = `error: ${errorMessage(e)}`;
      }
    }
    return summary;
  } finally {
    await releaseLease();
  }
}
