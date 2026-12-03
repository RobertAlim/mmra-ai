"use server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { aiAgents, modelPrices, notifications, tasks } from "@/db/schema";
import { requireAdmin, requireUser } from "@/lib/auth";
import { runCeoBriefing } from "@/lib/ceo";
import { AGENT_PERMISSIONS, AGENT_TOOLS, MODEL_TIERS } from "@/lib/constants";
import { runAgentNow, tick } from "@/lib/scheduler/engine";
import { backTo, bool, num, run, str } from "./helpers";

export async function updateAgentAction(fd: FormData) {
  const user = await requireAdmin();
  const id = str(fd, "agentId");
  await run(`/workforce/${id}`, async () => {
    const agent = await db.query.aiAgents.findFirst({ where: eq(aiAgents.id, id) });
    if (!agent) throw new Error("Agent not found");
    const perms = AGENT_PERMISSIONS.map((p) => p.key).filter((k) => fd.get(`perm:${k}`) === "on");
    const tools = AGENT_TOOLS.map((t) => t.key).filter((k) => fd.get(`tool:${k}`) === "on");
    const tier = str(fd, "modelTier");
    if (!MODEL_TIERS.includes(tier as never)) throw new Error("Invalid model tier");
    const days = [0, 1, 2, 3, 4, 5, 6].filter((d) => fd.get(`day:${d}`) === "on");
    const time = /^\d{2}:\d{2}$/;
    if (!time.test(str(fd, "workStart")) || !time.test(str(fd, "workEnd"))) throw new Error("Working hours must be HH:MM");
    const scheduleEnabled = bool(fd, "scheduleEnabled");
    await db
      .update(aiAgents)
      .set({
        name: str(fd, "name") || agent.name,
        role: str(fd, "role"),
        instructions: str(fd, "instructions") || agent.instructions,
        permissions: JSON.stringify(perms),
        tools: JSON.stringify(tools),
        modelTier: tier,
        model: str(fd, "model").slice(0, 100) || null,
        maxRetries: Math.max(0, Math.min(5, num(fd, "maxRetries") ?? 2)),
        active: bool(fd, "active"),
        scheduleEnabled,
        runEveryMinutes: Math.max(5, num(fd, "runEveryMinutes") ?? 60),
        batchSize: Math.max(1, Math.min(100, num(fd, "batchSize") ?? 10)),
        workingDays: JSON.stringify(days),
        workStart: str(fd, "workStart"),
        workEnd: str(fd, "workEnd"),
        ...(scheduleEnabled && !agent.nextRunAt ? { nextRunAt: new Date() } : {}),
      })
      .where(eq(aiAgents.id, id));
    return `Saved by ${user.email}`;
  });
}

export async function runAgentAction(fd: FormData) {
  await requireAdmin();
  const id = str(fd, "agentId");
  await run(backTo(fd, `/workforce/${id}`), async () => {
    const agent = await db.query.aiAgents.findFirst({ where: eq(aiAgents.id, id) });
    if (!agent) throw new Error("Agent not found");
    if (!agent.active) throw new Error("Agent is inactive");
    return await runAgentNow(agent);
  });
}

export async function tickAction(fd: FormData) {
  await requireAdmin();
  await run(backTo(fd, "/workforce"), async () => {
    const r = await tick();
    return `Scheduler: ${Object.entries(r).map(([k, v]) => `${k}: ${v}`).join(" · ") || "nothing due"}`;
  });
}

export async function ceoBriefingAction() {
  await requireUser();
  await run("/", async () => {
    await runCeoBriefing(true);
    return "Briefing generated";
  });
}

export async function markNotificationsReadAction() {
  await requireUser();
  await run("/", async () => {
    await db.update(notifications).set({ readAt: new Date() });
    return "Notifications cleared";
  });
}

export async function saveModelPriceAction(fd: FormData) {
  await requireAdmin();
  await run("/workforce/costs", async () => {
    const model = str(fd, "model");
    const input = num(fd, "inputPerMTok");
    const output = num(fd, "outputPerMTok");
    if (!model || input === null || output === null) throw new Error("Enter model and both prices");
    await db
      .insert(modelPrices)
      .values({ model, inputPerMTok: input, outputPerMTok: output })
      .onConflictDoUpdate({ target: modelPrices.model, set: { inputPerMTok: input, outputPerMTok: output } });
    return "Model price saved (applies to future calls)";
  });
}

export async function updateTaskAction(fd: FormData) {
  await requireUser();
  const id = str(fd, "taskId");
  await run(backTo(fd, "/tasks"), async () => {
    const status = str(fd, "status");
    if (!["OPEN", "IN_PROGRESS", "DONE", "CANCELLED"].includes(status)) throw new Error("Invalid status");
    await db.update(tasks).set({ status, completedAt: status === "DONE" ? new Date() : null }).where(eq(tasks.id, id));
    return "Task updated";
  });
}

export async function createTaskAction(fd: FormData) {
  const user = await requireUser();
  await run(backTo(fd, "/tasks"), async () => {
    if (!str(fd, "title")) throw new Error("Enter a title");
    await db.insert(tasks).values({
      title: str(fd, "title"),
      description: str(fd, "description"),
      priority: str(fd, "priority") || "NORMAL",
      department: str(fd, "department") || "SALES",
      leadId: str(fd, "leadId") || null,
      projectId: str(fd, "projectId") || null,
      dueAt: str(fd, "dueAt") ? new Date(str(fd, "dueAt")) : null,
      createdBy: user.email,
    });
    return "Task created";
  });
}
