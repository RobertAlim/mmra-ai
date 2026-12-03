/**
 * Structured client requirements for a project (workflow Step 1 → 2).
 * - Staff can edit requirements directly.
 * - The Sales Agent can turn a client's free-text request into structured requirements.
 *   It only records what the client actually said; everything else stays "unknown" and is
 *   listed as missing information. Existing values are never overwritten with blanks.
 */
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { agentMessages, clientContacts, projects } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent } from "./agents/registry";
import { generateJson } from "./ai/provider";
import { logProjectActivity, type Actor } from "./projects";
import { audit } from "./security";
import { mergeRequirements, missingClientRequirements, parseRequirements, RequirementsSchema, summarizeRequirements, type Requirements } from "./sales/requirements";

export async function projectRequirementsView(projectId: string) {
  const p = await db.query.projects.findFirst({ where: eq(projects.id, projectId) });
  if (!p) throw new Error("Project not found");
  const req = parseRequirements(p.requirements);
  const contacts = p.clientId
    ? await db.query.clientContacts.findMany({ where: and(eq(clientContacts.clientId, p.clientId), isNull(clientContacts.deletedAt)) })
    : [];
  const hasContact = !!p.siteContactId || contacts.some((c) => c.phone || c.email);
  return { req, missing: missingClientRequirements(req, { establishmentType: p.establishmentType, location: p.location, hasContact }), summary: summarizeRequirements(req) };
}

export async function saveProjectRequirements(projectId: string, req: Requirements, actor: Actor) {
  const p = await db.query.projects.findFirst({ where: eq(projects.id, projectId) });
  if (!p || p.deletedAt) throw new Error("Project not found");
  const parsed = RequirementsSchema.parse(req);
  await db
    .update(projects)
    .set({
      requirements: JSON.stringify(parsed),
      requirementsUpdatedAt: new Date(),
      // Keep the project header in sync when it was empty.
      ...(p.establishmentType ? {} : parsed.propertyType ? { establishmentType: parsed.propertyType } : {}),
      ...(p.location ? {} : parsed.siteAddress ? { location: parsed.siteAddress } : {}),
    })
    .where(eq(projects.id, projectId));
  await logProjectActivity(projectId, "REQUIREMENTS", `Requirements updated: ${summarizeRequirements(parsed) || "(cleared)"}`, actor);
  await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "project.requirements", entityType: "project", entityId: projectId, projectId });
}

const Intake = z.object({
  requirements: RequirementsSchema.partial().default({}),
  missingInfo: z.array(z.string()).default([]),
  questionsForClient: z.array(z.string()).default([]),
  summary: z.string().default(""),
});

/** Sales Agent: structure a client's request text into project requirements (spec §3B). */
export async function intakeRequirements(projectId: string, clientText: string, actor: Actor) {
  const text = clientText.trim();
  if (text.length < 10) throw new Error("Paste the client's request (at least a sentence)");
  if (text.length > 8000) throw new Error("Text is too long (max 8,000 characters)");
  const agent = await getAgent(AGENT_KEYS.QUALIFICATION);
  if (!agent || !can(agent, "leads.qualify")) throw new Error("Sales Agent is inactive or lacks permission");
  const p = await db.query.projects.findFirst({ where: eq(projects.id, projectId) });
  if (!p || p.deletedAt) throw new Error("Project not found");
  const current = parseRequirements(p.requirements);

  const { data } = await generateJson(
    {
      purpose: "qualification",
      agentKey: agent.key,
      agentTier: agent.modelTier,
      system: await buildSystemPrompt(
        agent,
        "You structure CCTV client requirements. Record ONLY facts the client stated. Never estimate, assume or fill gaps – leave unknown fields out and list them as missing information.",
      ),
      refs: { projectId, leadId: p.leadId },
      maxTokens: 1500,
      prompt: `Project: ${p.name} (${p.establishmentType || "establishment unknown"}, ${p.location || "location unknown"})
Already recorded requirements: ${JSON.stringify(current)}

Client's request (verbatim):
"""${text}"""

Return JSON:
{"requirements": {"propertyType": string, "siteAddress": string, "areas": [{"name": string, "environment": "indoor"|"outdoor"|"mixed"|"unknown", "cameras": number|null, "notes": string}], "approxCameraCount": number|null, "coverage": "indoor"|"outdoor"|"both"|"", "recordingDays": number|null, "resolution": string, "remoteViewing": boolean|null, "nightVision": boolean|null, "audio": boolean|null, "backupPower": boolean|null, "backupHours": number|null, "expandable": boolean|null, "existingCabling": string, "budgetRange": string, "timeline": string, "notes": string},
 "missingInfo": string[], "questionsForClient": string[], "summary": string}
Include in "requirements" only fields the client explicitly stated.`,
    },
    Intake,
  );

  const merged = mergeRequirements(current, data.requirements as Partial<Requirements>);
  await saveProjectRequirements(projectId, merged, { type: "AGENT", id: agent.key, label: agent.name });
  const view = await projectRequirementsView(projectId);
  await logProjectActivity(
    projectId,
    "AGENT",
    `Sales Agent structured the client's request (requested by ${actor.label}). ${data.summary}${view.missing.length ? ` Missing: ${view.missing.join(", ")}.` : " All core requirements captured."}`,
    { type: "AGENT", id: agent.key, label: agent.name },
  );
  // Structured handoff to the Coordinator so it can request the missing information.
  await db.insert(agentMessages).values({
    fromAgentKey: agent.key,
    toAgentKey: AGENT_KEYS.CEO,
    projectId,
    kind: view.missing.length ? "REQUEST_INFO" : "RESULT",
    content: JSON.stringify({ missing: view.missing, questionsForClient: data.questionsForClient, summary: data.summary }),
  });
  return { missing: view.missing, questions: data.questionsForClient, summary: data.summary };
}
