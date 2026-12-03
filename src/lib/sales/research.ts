/**
 * Lead Research Agent.
 * Permitted sources only: the CRM record itself and the prospect's OWN public website
 * (homepage only, robots.txt respected, cached per domain to avoid duplicate research).
 * No scraping of directories/social networks and no harvesting of personal contact details.
 */
import { leadReachable } from "@/lib/comms/optout";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { leads, reports, researchCache } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent, hasTool } from "@/lib/agents/registry";
import { generateText } from "@/lib/ai/provider";
import { addActivity, logExecution } from "@/lib/log";
import { errorMessage, truncate } from "@/lib/util";
import { changeStage } from "./leads";

const CACHE_DAYS = 30;
const UA = "MMRA-LeadResearch/1.0 (+business research; respects robots.txt)";

function domainOf(url: string) {
  try {
    const u = new URL(url.startsWith("http") ? url : `https://${url}`);
    return u;
  } catch {
    return null;
  }
}

async function robotsAllows(origin: string, path = "/") {
  try {
    const res = await fetch(`${origin}/robots.txt`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return true; // no robots.txt → allowed
    const txt = await res.text();
    let applies = false;
    for (const raw of txt.split(/\r?\n/)) {
      const line = raw.split("#")[0].trim();
      if (!line) continue;
      const [k, ...rest] = line.split(":");
      const v = rest.join(":").trim();
      if (/^user-agent$/i.test(k)) applies = v === "*" || /mmra/i.test(v);
      else if (applies && /^disallow$/i.test(k) && v && path.startsWith(v)) return false;
    }
    return true;
  } catch {
    return true;
  }
}

function htmlToText(html: string) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#?\w+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Fetches the prospect's own homepage text (cached). Returns null when not permitted / unavailable. */
export async function fetchCompanyWebsite(website: string) {
  const url = domainOf(website);
  if (!url) return null;
  const key = `domain:${url.hostname}`;
  const cached = await db.query.researchCache.findFirst({ where: eq(researchCache.key, key) });
  if (cached && Date.now() - cached.createdAt.getTime() < CACHE_DAYS * 86_400_000) return cached.content || null;

  let content = "";
  if (await robotsAllows(url.origin)) {
    try {
      const res = await fetch(url.origin, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(10000) });
      if (res.ok && (res.headers.get("content-type") ?? "").includes("text/html")) {
        content = truncate(htmlToText((await res.text()).slice(0, 400_000)), 6000);
      }
    } catch {
      content = "";
    }
  }
  await db
    .insert(researchCache)
    .values({ key, content })
    .onConflictDoUpdate({ target: researchCache.key, set: { content, createdAt: new Date() } });
  return content || null;
}

export async function researchLead(leadId: string) {
  const agent = await getAgent(AGENT_KEYS.LEAD_RESEARCH);
  if (!agent || !can(agent, "leads.research")) throw new Error("Lead Research Agent is inactive or lacks permission");
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId), with: { company: true, contact: true } });
  if (!lead) throw new Error("Lead not found");

  if (lead.stage === "NEW_LEAD") await changeStage(lead.id, "RESEARCHING", { agentKey: agent.key });

  let website: string | null = null;
  if (lead.company?.website && hasTool(agent, "web_research")) website = await fetchCompanyWebsite(lead.company.website);

  const system = await buildSystemPrompt(agent);
  const result = await generateText({
    purpose: "research",
    agentKey: agent.key,
    agentTier: agent.modelTier,
    system,
    refs: { leadId },
    maxTokens: 900,
    prompt: `CRM record:
- Lead: ${lead.title}
- Company: ${lead.company?.name ?? "(none)"}; industry: ${lead.company?.industry || "unknown"}; city: ${lead.company?.city || "unknown"}; address: ${lead.company?.address || "unknown"}
- Contact: ${lead.contact?.fullName ?? "unknown"} ${lead.contact?.position ? `(${lead.contact.position})` : ""}
- Source: ${lead.source} ${lead.sourceDetail}
- Notes/requirements: ${lead.requirementsSummary || "(none)"}

${website ? `Text from the company's own public website (homepage):\n"""${website}"""` : "No website text available."}

Write a research brief (max 200 words) with headings: Business overview · Likely security needs · Sites/scale indicators · Talking points for introduction · Unknowns to clarify. Mark inferences as "(inferred)".`,
  });

  await db.update(leads).set({ research: result.text, researchedAt: new Date() }).where(eq(leads.id, leadId));
  await addActivity(leadId, "RESEARCH", `Research completed${website ? " (company website reviewed)" : ""}.`, { agentKey: agent.key });
  return result.text;
}

/** Scheduled batch: research new leads that have not been researched yet (no duplicate research). */
export async function runLeadResearchBatch(limit: number) {
  const batch = await db.query.leads.findMany({
    where: and(inArray(leads.stage, ["NEW_LEAD", "RESEARCHING"]), isNull(leads.researchedAt), eq(leads.doNotContact, false)),
    orderBy: asc(leads.createdAt),
    limit,
  });
  let n = 0;
  for (const l of batch) {
    if (!(await leadReachable(l))) continue;
    try {
      await researchLead(l.id);
      await logExecution({ agentKey: AGENT_KEYS.LEAD_RESEARCH, action: "lead.research", status: "SUCCESS", entityType: "lead", entityId: l.id });
      n++;
    } catch (e) {
      await logExecution({ agentKey: AGENT_KEYS.LEAD_RESEARCH, action: "lead.research", status: "FAILED", detail: errorMessage(e), entityType: "lead", entityId: l.id });
      break;
    }
  }
  return n;
}

/**
 * Identify potential customers: produces a prospecting plan (ideal customer profile, segments,
 * permitted sources to look in, and qualification cues) from MMRA's own won/lost history.
 * It never fabricates clients or contacts – actual leads come from inquiries, referrals,
 * directory entries and manual registration.
 */
export async function generateProspectingPlan() {
  const agent = await getAgent(AGENT_KEYS.LEAD_RESEARCH);
  if (!agent || !can(agent, "leads.research")) throw new Error("Lead Research Agent is inactive or lacks permission");
  const history = await db.query.leads.findMany({
    with: { company: true },
    orderBy: desc(leads.createdAt),
    limit: 200,
  });
  const rows = history
    .map((l) => `${l.stage} | ${l.company?.industry || "?"} | ${l.company?.city || "?"} | ${l.source} | ${l.requirementsSummary.slice(0, 120)}`)
    .join("\n");
  const system = await buildSystemPrompt(agent);
  const result = await generateText({
    purpose: "research",
    agentKey: agent.key,
    agentTier: agent.modelTier,
    system,
    maxTokens: 1200,
    prompt: `Our CRM history (stage | industry | city | source | requirements):\n${rows || "(no history yet)"}\n
Produce a prospecting plan for MMRA's CCTV services: 1) ideal customer profile, 2) 4–6 target segments with why they need CCTV, 3) which PERMITTED sources to use for each (public business directories, chambers of commerce, referrals from past clients, inbound campaigns) — no scraping or purchased lists, 4) qualifying questions. Do not invent specific company names or contacts. If history is empty, say the plan is based on general market reasoning.`,
  });
  const [row] = await db
    .insert(reports)
    .values({ kind: "PROSPECTING_PLAN", title: `Prospecting plan – ${new Date().toISOString().slice(0, 10)}`, content: result.text, agentKey: agent.key })
    .returning();
  return row;
}
