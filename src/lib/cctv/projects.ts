/**
 * CCTV Project Workforce. Works ONLY on projects created by AUTHORIZE PROJECT (status ACTIVE).
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent } from "@/lib/agents/registry";
import { generateText } from "@/lib/ai/provider";
import { logExecution } from "@/lib/log";
import { errorMessage } from "@/lib/util";

export async function runProjectPlanning(limit = 3) {
  const pm = await getAgent(AGENT_KEYS.PROJECT_MANAGER);
  if (!pm || !can(pm, "projects.plan")) return 0;
  const pending = await db.query.projects.findMany({ where: and(eq(projects.status, "IN_PROGRESS"), eq(projects.plan, "")), with: { handoff: true }, limit });
  let n = 0;
  for (const p of pending) {
    const h = p.handoff;
    if (!p.executionAuthorizedAt || !h || h.status !== "AUTHORIZED") continue; // defense in depth: authorized projects only
    try {
      const result = await generateText({
        purpose: "project_planning",
        agentKey: pm.key,
        agentTier: pm.modelTier,
        system: await buildSystemPrompt(pm),
        refs: { projectId: p.id, leadId: p.leadId },
        maxTokens: 1500,
        prompt: `Authorized project ${p.code} – ${p.name}
Approved scope:\n${h.approvedScope}
Equipment: ${h.equipmentRequirements}
Installation requirements:\n${h.installationRequirements}
Customer commitments:\n${h.customerCommitments}
Planned start: ${p.startDate?.toISOString().slice(0, 10) ?? "TBD"}, duration ${h.durationDays} day(s).

Write the execution plan: phases with day ranges, materials checklist, customer site-readiness checklist, quality checks, risks & mitigations. Do not change scope or price.`,
      });
      await db.update(projects).set({ plan: result.text }).where(eq(projects.id, p.id));
      await logExecution({ agentKey: pm.key, action: "project.plan", status: "SUCCESS", entityType: "project", entityId: p.id, detail: p.code });
      n++;
    } catch (e) {
      await logExecution({ agentKey: pm.key, action: "project.plan", status: "FAILED", entityType: "project", entityId: p.id, detail: errorMessage(e) });
      break;
    }
  }
  return n;
}
