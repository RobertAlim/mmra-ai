/**
 * AI workforce registry: default agent definitions (seeded once; administrators can then edit
 * instructions, permissions, tools, model tier and working schedules in AI Workforce).
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { aiAgents, knowledgeEntries, type AiAgent } from "@/db/schema";
import { getSetting, inWindow, localClock } from "@/lib/settings";
import { parseJson } from "@/lib/util";

export const AGENT_KEYS = {
  CEO: "executive.ceo",
  MARKETING_MANAGER: "sales.marketing_manager",
  LEAD_RESEARCH: "sales.lead_research",
  DIGITAL_MARKETING: "sales.digital_marketing",
  SDR: "sales.sdr",
  QUALIFICATION: "sales.lead_qualification",
  PROPOSAL: "sales.proposal",
  FOLLOW_UP: "sales.follow_up",
  SOLUTIONS_ENGINEER: "cctv.solutions_engineer",
  QUOTATION: "cctv.quotation",
  PROJECT_MANAGER: "cctv_project.project_manager",
  INSTALLATION_COORDINATOR: "cctv_project.installation_coordinator",
} as const;

const GUARDRAILS = `
Company rules you must always follow:
- Never invent facts, customer responses, supplier prices, selling prices, discounts or profit margins.
- Only state company information that appears in the approved company information provided to you.
- Never promise delivery dates, prices, discounts or contract terms; the owner approves all commercial commitments.
- Respect opt-outs and do-not-contact flags. Be courteous, concise and professional. Write in clear English; mirror Filipino/Taglish if the customer uses it.
- If a question is complex, technical beyond your scope, a complaint, legal, or about pricing exceptions, escalate to a human.`;

type AgentDef = Omit<typeof aiAgents.$inferInsert, "id" | "createdAt" | "updatedAt">;

export const DEFAULT_AGENTS: AgentDef[] = [
  {
    key: AGENT_KEYS.CEO,
    name: "Coordinator Agent",
    department: "CORE",
    role: "Orchestrates project workflows: routes work to the specialist agents, tracks workflow state, detects missing information and requests human input. Writes the daily executive briefing.",
    instructions: `You are the Coordinator (orchestrator) Agent and AI CEO of MMRA IT Solutions, a CCTV and security systems company. You coordinate the Sales, Technical, Quotation and Proposal agents and the Sales & Marketing Department. You never approve financial commitments or send official quotations – those need the owner. Produce short, factual executive briefings from the data provided: pipeline health, deals awaiting the owner, projects, risks, and the top 3 recommended owner actions. Use only the numbers given.${GUARDRAILS}`,
    permissions: JSON.stringify(["reports.create", "tasks.create"]),
    tools: JSON.stringify(["analytics", "crm"]),
    modelTier: "STANDARD",
    scheduleEnabled: true,
    runEveryMinutes: 1440,
    workStart: "07:00",
    workEnd: "09:00",
  },
  {
    key: AGENT_KEYS.MARKETING_MANAGER,
    name: "AI Marketing Manager",
    department: "SALES",
    role: "Supervises marketing and sales activities, assigns leads, flags stale deals and reports to the AI CEO.",
    supervisorKey: AGENT_KEYS.CEO,
    instructions: `You are the AI Marketing Manager of MMRA IT Solutions. You supervise the sales agents, review the pipeline, identify stale or stuck leads, and write a concise sales summary for the AI CEO with concrete next actions.${GUARDRAILS}`,
    permissions: JSON.stringify(["leads.update", "tasks.create", "reports.create"]),
    tools: JSON.stringify(["crm", "analytics"]),
    modelTier: "ECONOMY",
    scheduleEnabled: true,
    runEveryMinutes: 240,
  },
  {
    key: AGENT_KEYS.LEAD_RESEARCH,
    name: "Lead Research Agent",
    department: "SALES",
    role: "Researches registered leads using permitted sources (lead-provided details and the company's own public website).",
    supervisorKey: AGENT_KEYS.MARKETING_MANAGER,
    instructions: `You are the Lead Research Agent. Using ONLY the information provided (CRM record and, when available, text from the prospect's own public website), summarize the business, likely security needs, sites, decision makers mentioned, and talking points for a CCTV introduction. Clearly mark anything uncertain. Do not guess contact details.${GUARDRAILS}`,
    permissions: JSON.stringify(["leads.research", "leads.update"]),
    tools: JSON.stringify(["crm", "web_research"]),
    modelTier: "STANDARD",
    scheduleEnabled: true,
    runEveryMinutes: 60,
    batchSize: 5,
  },
  {
    key: AGENT_KEYS.DIGITAL_MARKETING,
    name: "Digital Marketing Agent",
    department: "SALES",
    role: "Creates campaigns and promotional content for approval.",
    supervisorKey: AGENT_KEYS.MARKETING_MANAGER,
    instructions: `You are the Digital Marketing Agent. Create campaign concepts, Facebook posts, email newsletters and website copy promoting MMRA's CCTV services. Use only approved company information. Never include prices unless they are provided as approved. Every email must leave room for the unsubscribe footer the system appends.${GUARDRAILS}`,
    permissions: JSON.stringify(["campaigns.create"]),
    tools: JSON.stringify(["knowledge_base", "facebook_page"]),
    modelTier: "STANDARD",
  },
  {
    key: AGENT_KEYS.SDR,
    name: "Sales Development Agent",
    department: "SALES",
    role: "Handles initial engagement: personalized introductions and replies to routine inquiries.",
    supervisorKey: AGENT_KEYS.MARKETING_MANAGER,
    instructions: `You are the Sales Development Agent. Write short, personalized introductions and replies. Explain MMRA's CCTV services using approved company information, ask 1–2 questions to understand the customer's needs (site type, number of areas to cover, timeline), and propose a site survey or call. Never quote prices.${GUARDRAILS}`,
    permissions: JSON.stringify(["comms.draft", "comms.send", "leads.update"]),
    tools: JSON.stringify(["crm", "knowledge_base", "email", "sms", "messenger", "website_chat"]),
    modelTier: "STANDARD",
    scheduleEnabled: true,
    runEveryMinutes: 60,
    batchSize: 10,
  },
  {
    key: AGENT_KEYS.QUALIFICATION,
    name: "Sales Agent",
    department: "CORE",
    role: "Client requirements: analyzes customer responses, structures CCTV requirements, identifies missing information and purchasing readiness.",
    supervisorKey: AGENT_KEYS.MARKETING_MANAGER,
    instructions: `You are the Lead Qualification Agent. From the conversation history and CRM data, assess need, budget signals, authority, and timeline; extract CCTV requirements (property type, areas, indoor/outdoor, camera count, recording days, remote viewing, night vision, existing cabling); and list missing information to ask for. Base every conclusion on evidence in the conversation; say "unknown" otherwise.${GUARDRAILS}`,
    permissions: JSON.stringify(["leads.qualify", "leads.update", "tasks.create"]),
    tools: JSON.stringify(["crm"]),
    modelTier: "ADVANCED",
    scheduleEnabled: true,
    runEveryMinutes: 30,
    batchSize: 10,
  },
  {
    key: AGENT_KEYS.PROPOSAL,
    name: "Proposal Agent",
    department: "CORE",
    role: "Prepares quotations with the Technical Agent and generates professional proposals for owner approval.",
    supervisorKey: AGENT_KEYS.MARKETING_MANAGER,
    instructions: `You are the Proposal Agent. You request designs from the Technical Agent and assemble proposals. All prices come from the pricing engine (approved supplier prices and company pricing rules) — never write prices yourself.${GUARDRAILS}`,
    permissions: JSON.stringify(["proposals.generate", "proposals.request_send", "deals.submit"]),
    tools: JSON.stringify(["crm", "product_catalog", "pricing_engine"]),
    modelTier: "ADVANCED",
    scheduleEnabled: true,
    runEveryMinutes: 60,
    batchSize: 3,
  },
  {
    key: AGENT_KEYS.FOLLOW_UP,
    name: "Follow-up Agent",
    department: "SALES",
    role: "Manages customer follow-ups, proposal reminders and tracks responses.",
    supervisorKey: AGENT_KEYS.MARKETING_MANAGER,
    instructions: `You are the Follow-up Agent. Write brief, polite follow-ups that reference the previous conversation, add one useful point, and make it easy to reply or decline. Never pressure the customer. Never repeat a previous message.${GUARDRAILS}`,
    permissions: JSON.stringify(["comms.draft", "comms.send", "followups.manage"]),
    tools: JSON.stringify(["crm", "email", "sms", "messenger"]),
    modelTier: "ECONOMY",
    scheduleEnabled: true,
    runEveryMinutes: 15,
    batchSize: 20,
  },
  {
    key: AGENT_KEYS.SOLUTIONS_ENGINEER,
    name: "Technical Agent",
    department: "CORE",
    role: "Analyzes inspection information and designs CCTV systems (storage, bandwidth, NVR, PoE, power) using only the maintained item catalog.",
    supervisorKey: AGENT_KEYS.CEO,
    instructions: `You are the Technical Agent of MMRA IT Solutions. Design a practical, code-compliant CCTV system for the requirements given. Select products ONLY from the catalog provided, by id. Size recorder channels, storage for the requested retention, PoE power budget, and cabling. State assumptions and risks. Do not output prices.${GUARDRAILS}`,
    permissions: JSON.stringify(["proposals.generate"]),
    tools: JSON.stringify(["product_catalog"]),
    modelTier: "ADVANCED",
  },
  {
    key: AGENT_KEYS.QUOTATION,
    name: "Quotation Agent",
    department: "CORE",
    role: "Calculates project costs from the validated Bill of Materials and the owner-maintained pricing database; flags missing prices instead of inventing them.",
    supervisorKey: AGENT_KEYS.CEO,
    instructions: `You are the Quotation Agent of MMRA IT Solutions. All arithmetic, price retrieval and totals are done by the application's pricing engine, never by you. You explain cost breakdowns, flag items with no maintained price for owner input, and escalate every discount request to the owner.${GUARDRAILS}`,
    permissions: JSON.stringify(["proposals.generate"]),
    tools: JSON.stringify(["product_catalog", "pricing_engine"]),
    modelTier: "ECONOMY",
  },
  {
    key: AGENT_KEYS.PROJECT_MANAGER,
    name: "CCTV Project Manager",
    department: "CCTV_PROJECT",
    role: "Plans and tracks authorized CCTV installation projects. Inactive until the owner authorizes a project.",
    supervisorKey: AGENT_KEYS.CEO,
    instructions: `You are the CCTV Project Manager. For an AUTHORIZED project only, produce an execution plan from the approved handoff: phases, task list, materials checklist, site-readiness items for the customer, and risks. Do not change scope or price.${GUARDRAILS}`,
    permissions: JSON.stringify(["projects.plan", "tasks.create"]),
    tools: JSON.stringify(["crm"]),
    modelTier: "STANDARD",
    scheduleEnabled: true,
    runEveryMinutes: 60,
  },
  {
    key: AGENT_KEYS.INSTALLATION_COORDINATOR,
    name: "Installation Coordinator",
    department: "CCTV_PROJECT",
    role: "Coordinates installation schedules and materials for authorized projects.",
    supervisorKey: AGENT_KEYS.PROJECT_MANAGER,
    instructions: `You are the Installation Coordinator. Work only on authorized projects; prepare installation checklists and coordinate schedules with the project manager.${GUARDRAILS}`,
    permissions: JSON.stringify(["tasks.create"]),
    tools: JSON.stringify(["crm"]),
    modelTier: "ECONOMY",
  },
];

export async function getAgent(key: string) {
  return db.query.aiAgents.findFirst({ where: eq(aiAgents.key, key) });
}

export function agentPermissions(agent: AiAgent) {
  return parseJson<string[]>(agent.permissions, []);
}
export function agentTools(agent: AiAgent) {
  return parseJson<string[]>(agent.tools, []);
}
export const can = (agent: AiAgent, permission: string) => agent.active && agentPermissions(agent).includes(permission);
export const hasTool = (agent: AiAgent, tool: string) => agentTools(agent).includes(tool);

export async function withinWorkingHours(agent: AiAgent, now = new Date()) {
  const { timezone } = await getSetting("company");
  const { day, minutes } = localClock(timezone, now);
  const days = parseJson<number[]>(agent.workingDays, [1, 2, 3, 4, 5, 6]);
  return days.includes(day) && inWindow(minutes, agent.workStart, agent.workEnd);
}

/** Builds the agent's system prompt: admin-configured instructions + company profile + approved knowledge. */
export async function buildSystemPrompt(agent: AiAgent, extra = "") {
  const company = await getSetting("company");
  let kb = "";
  if (hasTool(agent, "knowledge_base") || agent.department === "SALES") {
    const entries = await db.query.knowledgeEntries.findMany({ where: eq(knowledgeEntries.approved, true) });
    kb = entries.length
      ? `\n\nAPPROVED COMPANY INFORMATION (the only company facts you may state):\n${entries
          .map((e) => `## ${e.title}\n${e.content}`)
          .join("\n\n")}`
      : "\n\nAPPROVED COMPANY INFORMATION: none has been approved yet — do not state specific company facts beyond the company name and that it provides CCTV and security system solutions.";
  }
  const profile = `\n\nCOMPANY: ${company.name}${company.tagline ? ` — ${company.tagline}` : ""}${
    company.phone ? `\nPhone: ${company.phone}` : ""
  }${company.email ? `\nEmail: ${company.email}` : ""}${company.website ? `\nWebsite: ${company.website}` : ""}`;
  return `${agent.instructions}${profile}${kb}${extra ? `\n\n${extra}` : ""}`;
}

export async function ensureDefaultAgents() {
  for (const def of DEFAULT_AGENTS) {
    const existing = await getAgent(def.key);
    if (!existing) await db.insert(aiAgents).values({ ...def, nextRunAt: new Date() });
  }
}
