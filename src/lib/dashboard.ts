/** Executive dashboard figures – all computed from live records (no sample data). */
import { and, count, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentExecutions, aiAgents, approvals, leadActivities, leads, projectActivities, projects, siteInspections, technicalReports } from "@/db/schema";
import { aiConfigured } from "./ai/provider";
import { AGENT_KEYS } from "./agents/registry";
import { OPEN_PROJECT_STATUSES, PROJECT_STATUS } from "./projects";

const monthStart = (offset = 0) => {
  const d = new Date();
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  d.setMonth(d.getMonth() + offset);
  return d;
};

const trend = (now: number, before: number) => (before === 0 ? (now > 0 ? null : 0) : Math.round(((now - before) / before) * 100));

export async function dashboardData(opts: { technicianId?: string } = {}) {
  const thisMonth = monthStart(0);
  const lastMonth = monthStart(-1);
  const scope = and(isNull(projects.deletedAt), opts.technicianId ? eq(projects.assignedTechnicianId, opts.technicianId) : undefined);

  const [[leadsNow], [leadsBefore], [projNow], [projBefore], byStatus, pendingApprovals, recent] = await Promise.all([
    db.select({ n: count() }).from(leads).where(and(isNull(leads.deletedAt), gte(leads.createdAt, thisMonth))),
    db.select({ n: count() }).from(leads).where(and(isNull(leads.deletedAt), gte(leads.createdAt, lastMonth), lt(leads.createdAt, thisMonth))),
    db.select({ n: count() }).from(projects).where(and(gte(projects.createdAt, thisMonth), scope)),
    db.select({ n: count() }).from(projects).where(and(gte(projects.createdAt, lastMonth), lt(projects.createdAt, thisMonth), scope)),
    db.select({ status: projects.status, n: count() }).from(projects).where(scope).groupBy(projects.status),
    db.query.approvals.findMany({ where: eq(approvals.status, "PENDING"), orderBy: desc(approvals.createdAt), with: { project: true, lead: { with: { company: true } } } }),
    db.query.projects.findMany({ where: scope, orderBy: desc(projects.updatedAt), limit: 6, with: { client: true } }),
  ]);

  const statusCount = (keys: string[]) => byStatus.filter((s) => keys.includes(s.status)).reduce((a, b) => a + b.n, 0);
  const activeProjects = statusCount(OPEN_PROJECT_STATUSES.filter((s) => s !== "ON_HOLD"));

  // Pipeline buckets (mirrors the workflow).
  const pipeline = [
    { label: "Planning", keys: ["PLANNING"], color: "#15803d" },
    { label: "Site Inspection", keys: ["SITE_INSPECTION"], color: "#84cc16" },
    { label: "Technical Design", keys: ["TECHNICAL_DESIGN"], color: "#4d7c0f" },
    { label: "Quotation", keys: ["QUOTATION"], color: "#d9f99d" },
    { label: "Proposal", keys: ["PROPOSAL", "AWAITING_AUTHORIZATION"], color: "#a3a3a3" },
    { label: "In Progress", keys: ["IN_PROGRESS"], color: "#0f766e" },
    { label: "Closed / Won", keys: ["COMPLETED"], color: "#22c55e" },
  ].map((b) => ({ label: b.label, color: b.color, value: statusCount(b.keys) }));
  const pipelineTotal = pipeline.reduce((a, b) => a + b.value, 0);

  // Monthly activity: project + lead activity entries for the last 7 months.
  const since = monthStart(-6);
  const month = (col: typeof projectActivities.createdAt | typeof leadActivities.createdAt) => sql<string>`to_char(date_trunc('month', ${col}), 'YYYY-MM')`;
  const [pa, la] = await Promise.all([
    db.select({ m: month(projectActivities.createdAt), n: count() }).from(projectActivities).where(gte(projectActivities.createdAt, since)).groupBy(sql`1`),
    opts.technicianId ? Promise.resolve([] as { m: string; n: number }[]) : db.select({ m: month(leadActivities.createdAt), n: count() }).from(leadActivities).where(gte(leadActivities.createdAt, since)).groupBy(sql`1`),
  ]);
  const activity = Array.from({ length: 7 }, (_, i) => {
    const d = monthStart(i - 6);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const value = [...pa, ...la].filter((r) => r.m === key).reduce((a, b) => a + Number(b.n), 0);
    return { label: d.toLocaleString("en-US", { month: "short" }), value };
  });

  // Core agents panel.
  const coreKeys = [AGENT_KEYS.CEO, AGENT_KEYS.QUALIFICATION, AGENT_KEYS.SOLUTIONS_ENGINEER, AGENT_KEYS.QUOTATION, AGENT_KEYS.PROPOSAL];
  const agents = await db.query.aiAgents.findMany({ where: inArray(aiAgents.key, coreKeys) });
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const failures = await db
    .select({ agentKey: agentExecutions.agentKey, n: count() })
    .from(agentExecutions)
    .where(and(eq(agentExecutions.status, "FAILED"), gte(agentExecutions.createdAt, hourAgo)))
    .groupBy(agentExecutions.agentKey);
  const agentPanel = coreKeys
    .map((k) => agents.find((a) => a.key === k))
    .filter((a): a is NonNullable<typeof a> => !!a)
    .map((a) => {
      const failed = failures.find((f) => f.agentKey === a.key)?.n ?? 0;
      return { id: a.id, name: a.name, role: a.role, ok: a.active && failed === 0 && aiConfigured(), active: a.active, failed };
    });
  // Site inspections KPI counts inspection records that are not yet validated (Phase 3).
  const [openInspections] = await db
    .select({ n: count() })
    .from(siteInspections)
    .where(and(isNull(siteInspections.deletedAt), sql`${siteInspections.status} <> 'VALIDATED'`, opts.technicianId ? eq(siteInspections.assignedTechnicianId, opts.technicianId) : undefined));

  // Technical KPI counts technical reports awaiting a supervisor's validation (Phase 4).
  const [reportsPending] = await db
    .select({ n: count() })
    .from(technicalReports)
    .innerJoin(projects, eq(projects.id, technicalReports.projectId))
    .where(and(eq(technicalReports.status, "FOR_VALIDATION"), opts.technicianId ? eq(projects.assignedTechnicianId, opts.technicianId) : undefined));

  const aiOk = aiConfigured();
  const systemStatus = !aiOk ? "AI provider key missing" : agentPanel.some((a) => !a.ok) ? "Attention needed" : "All Systems Online";

  const quotationsPending = pendingApprovals.filter((a) => a.type === "QUOTATION_APPROVAL" || a.type === "PROPOSAL_SEND" || a.type === "DISCOUNT").length;
  const proposalsPending = pendingApprovals.filter((a) => a.type === "PROPOSAL_RELEASE").length;

  return {
    kpis: {
      leadsThisMonth: leadsNow.n,
      leadsTrend: trend(leadsNow.n, leadsBefore.n),
      activeProjects,
      projectsTrend: trend(projNow.n, projBefore.n),
      siteInspections: Number(openInspections.n),
      technicalPending: Number(reportsPending.n),
      quotationsPending,
      proposalsPending,
    },
    pipeline,
    pipelineTotal,
    activity,
    recent: recent.map((p) => ({ ...p, statusLabel: PROJECT_STATUS[p.status]?.label ?? p.status, progress: PROJECT_STATUS[p.status]?.progress ?? 0 })),
    approvals: pendingApprovals,
    agentPanel,
    systemStatus,
    aiOk,
  };
}
