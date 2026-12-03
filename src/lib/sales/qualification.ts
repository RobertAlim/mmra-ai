/**
 * Lead Qualification Agent: evaluates need/budget/authority/timeline from real conversation evidence,
 * extracts CCTV requirements, and advances or disqualifies the lead.
 */
import { leadReachable } from "@/lib/comms/optout";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { leads, messages } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent } from "@/lib/agents/registry";
import { generateJson } from "@/lib/ai/provider";
import { addActivity, logExecution } from "@/lib/log";
import { createTask } from "@/lib/tasks";
import { errorMessage } from "@/lib/util";
import { changeStage, recomputeScore, transcript } from "./leads";
import { mergeRequirements, missingForDesign, parseRequirements, RequirementsSchema, summarizeRequirements } from "./requirements";

const Level = z.enum(["strong", "some", "none", "unknown"]);
const Qualification = z.object({
  need: Level,
  budget: Level,
  authority: Level,
  timeline: Level,
  evidence: z.array(z.string()).default([]),
  requirements: RequirementsSchema.partial().default({}),
  missingInfo: z.array(z.string()).default([]),
  summary: z.string(),
  recommendation: z.enum(["keep_nurturing", "qualified", "ready_for_technical_assessment", "disqualify"]),
  disqualifyReason: z.string().default(""),
});

export async function qualifyLead(leadId: string, by: { userId?: string } = {}) {
  const agent = await getAgent(AGENT_KEYS.QUALIFICATION);
  if (!agent || !can(agent, "leads.qualify")) throw new Error("Lead Qualification Agent is inactive or lacks permission");
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId), with: { company: true, contact: true } });
  if (!lead) throw new Error("Lead not found");
  const history = await db.query.messages.findMany({ where: eq(messages.leadId, leadId), orderBy: asc(messages.createdAt) });
  const current = parseRequirements(lead.requirements);

  const { data } = await generateJson(
    {
      purpose: "qualification",
      agentKey: agent.key,
      agentTier: agent.modelTier,
      system: await buildSystemPrompt(agent),
      refs: { leadId },
      maxTokens: 1800,
      prompt: `Lead: ${lead.title} (${lead.company?.name ?? "no company"}, industry: ${lead.company?.industry || "unknown"})
Source: ${lead.source}. Notes: ${lead.requirementsSummary || "(none)"}
Research: ${lead.research || "(none)"}
Known requirements JSON: ${JSON.stringify(current)}
Conversation:
${transcript(history, 30) || "(no conversation yet)"}

Assess using only evidence above. Levels: strong | some | none | unknown.
"requirements" must follow this shape (omit unknown fields): {"propertyType": string, "siteAddress": string, "areas": [{"name": string, "environment": "indoor"|"outdoor"|"mixed"|"unknown", "cameras": number|null, "notes": string}], "approxCameraCount": number|null, "recordingDays": number|null, "resolution": string, "remoteViewing": boolean|null, "nightVision": boolean|null, "audio": boolean|null, "existingCabling": string, "approxCableMeters": number|null, "budgetRange": string, "timeline": string, "notes": string}
Return JSON: {"need","budget","authority","timeline","evidence": string[],"requirements": {...},"missingInfo": string[],"summary": string,"recommendation": "keep_nurturing"|"qualified"|"ready_for_technical_assessment"|"disqualify","disqualifyReason": string}`,
    },
    Qualification,
  );

  const merged = mergeRequirements(current, data.requirements as Record<string, unknown>);
  await db
    .update(leads)
    .set({
      qualification: JSON.stringify({ need: data.need, budget: data.budget, authority: data.authority, timeline: data.timeline, evidence: data.evidence, missingInfo: data.missingInfo, summary: data.summary, recommendation: data.recommendation }),
      qualifiedAt: new Date(),
      requirements: JSON.stringify(merged),
      requirementsSummary: summarizeRequirements(merged) || lead.requirementsSummary,
    })
    .where(eq(leads.id, leadId));
  await addActivity(leadId, "QUALIFICATION", `Qualification: need ${data.need}, budget ${data.budget}, authority ${data.authority}, timeline ${data.timeline}. ${data.summary}`, { agentKey: agent.key, userId: by.userId });

  const missing = missingForDesign(merged);
  const stage = lead.stage;
  const early = ["NEW_LEAD", "RESEARCHING", "CONTACTED", "INTERESTED", "QUALIFIED"].includes(stage);
  if (data.recommendation === "disqualify") {
    await createTask({
      title: "Qualification agent recommends disqualifying",
      description: data.disqualifyReason || data.summary,
      leadId,
      createdBy: agent.key,
    });
  } else if (early && data.recommendation === "ready_for_technical_assessment" && missing.length === 0) {
    await changeStage(leadId, "TECHNICAL_ASSESSMENT", { agentKey: agent.key }, "Requirements sufficient for technical design");
  } else if (early && ["qualified", "ready_for_technical_assessment"].includes(data.recommendation) && stage !== "QUALIFIED") {
    await changeStage(leadId, "QUALIFIED", { agentKey: agent.key }, data.summary.slice(0, 200));
  }
  if (missing.length && can(agent, "tasks.create")) {
    await createTask({ title: "Gather missing CCTV requirements", description: `Still needed: ${missing.join(", ")}`, leadId, createdBy: agent.key });
  }
  await recomputeScore(leadId);
  return data;
}

/** Scheduled: re-qualify leads that received new customer messages since their last qualification. */
export async function runQualificationBatch(limit: number) {
  const agent = await getAgent(AGENT_KEYS.QUALIFICATION);
  if (!agent || !can(agent, "leads.qualify")) return 0;
  const candidates = await db.query.leads.findMany({
    where: and(inArray(leads.stage, ["CONTACTED", "INTERESTED", "QUALIFIED", "TECHNICAL_ASSESSMENT"]), eq(leads.doNotContact, false)),
    orderBy: desc(leads.lastInboundAt),
    limit: limit * 3,
  });
  let n = 0;
  for (const l of candidates) {
    if (n >= limit) break;
    if (!l.lastInboundAt || (l.qualifiedAt && l.qualifiedAt >= l.lastInboundAt)) continue;
    if (!(await leadReachable(l))) continue;
    // Wait until the inbound message has been analyzed to avoid duplicate AI work.
    const unanalyzed = await db.query.messages.findFirst({ where: and(eq(messages.leadId, l.id), eq(messages.direction, "INBOUND"), eq(messages.analyzed, false)) });
    if (unanalyzed) continue;
    try {
      await qualifyLead(l.id);
      await logExecution({ agentKey: agent.key, action: "lead.qualify", status: "SUCCESS", entityType: "lead", entityId: l.id });
      n++;
    } catch (e) {
      await logExecution({ agentKey: agent.key, action: "lead.qualify", status: "FAILED", detail: errorMessage(e), entityType: "lead", entityId: l.id });
      break;
    }
  }
  return n;
}
