import { and, desc, eq, like } from "drizzle-orm";
import Link from "next/link";
import { prospectingPlanAction } from "@/app/actions/sales";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader, Stat, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { aiAgents, agentExecutions, reports } from "@/db/schema";
import { pendingApprovals } from "@/lib/approvals";
import { pricingReadiness } from "@/lib/cctv/pricing";
import { transportStatus } from "@/lib/comms/transports";
import { salesAnalytics } from "@/lib/sales/analytics";
import { fmtDate, money, pct } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function SalesOverview({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const [a, agents, summary, plan, logs, approvals, pricing] = await Promise.all([
    salesAnalytics(30),
    db.query.aiAgents.findMany({ where: eq(aiAgents.department, "SALES") }),
    db.query.reports.findFirst({ where: eq(reports.kind, "SALES_SUMMARY"), orderBy: desc(reports.createdAt) }),
    db.query.reports.findFirst({ where: eq(reports.kind, "PROSPECTING_PLAN"), orderBy: desc(reports.createdAt) }),
    db.query.agentExecutions.findMany({ where: and(like(agentExecutions.agentKey, "sales.%")), orderBy: desc(agentExecutions.createdAt), limit: 12 }),
    pendingApprovals(["OUTBOUND_MESSAGE", "PROPOSAL_SEND", "CAMPAIGN_LAUNCH", "SALES_DEAL", "PROJECT_ACTIVATION"]),
    pricingReadiness(),
  ]);
  const channels = transportStatus();
  return (
    <>
      <PageHeader title="Sales & Marketing" sub="AI Sales Department – last 30 days">
        <Link className="btn" href="/sales/leads/new">New lead</Link>
        <Link className="btn secondary" href="/sales/pipeline">Pipeline</Link>
      </PageHeader>
      <Flash sp={sp} />
      {!pricing.ok && (
        <div className="notice">
          Proposal generation is blocked until pricing is configured: {pricing.missing.join("; ")}. <Link href="/pricing/items">Products & pricing →</Link>
        </div>
      )}
      <div className="grid g6" style={{ marginBottom: 16 }}>
        <Stat label="Total leads" value={a.totals.leads} href="/sales/leads" />
        <Stat label="Contacted" value={a.totals.contacted} hint={pct(a.conversion.leadToContacted)} />
        <Stat label="Qualified" value={a.totals.qualified} hint={pct(a.conversion.contactedToQualified)} />
        <Stat label="Proposals" value={a.totals.proposals} href="/sales/proposals" />
        <Stat label="Pipeline value" value={money(a.revenue.pipelineRevenue)} hint={`GP ${money(a.revenue.pipelineProfit)}`} />
        <Stat label="Pending approvals" value={approvals.length} href="/sales/approvals" />
      </div>
      <div className="grid g2">
        <div className="card">
          <h2>AI sales team</h2>
          <table>
            <tbody>
              {agents.map((ag) => (
                <tr key={ag.id}>
                  <td><Link href={`/workforce/${ag.id}`}>{ag.name}</Link></td>
                  <td>{ag.active ? <span className="badge ok">active</span> : <span className="badge mute">inactive</span>}</td>
                  <td className="small muted">{ag.scheduleEnabled ? `every ${ag.runEveryMinutes}m` : "on demand"}</td>
                  <td className="small muted">{fmtDate(ag.lastRunAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 style={{ marginTop: 14 }}>Channels</h3>
          <div className="row">
            {Object.entries(channels).map(([k, v]) => (
              <span key={k} className={`badge ${v.configured ? "ok" : "mute"}`} title={v.detail}>{k.toLowerCase()} {v.configured ? "✓" : "–"}</span>
            ))}
          </div>
        </div>
        <div className="card">
          <div className="row between"><h2>Marketing Manager summary</h2><span className="small muted">{summary ? fmtDate(summary.createdAt) : ""}</span></div>
          {summary ? <pre>{summary.content}</pre> : <Empty>No summary yet – the AI Marketing Manager writes one daily when there is activity.</Empty>}
        </div>
      </div>
      <div className="grid g2">
        <div className="card">
          <div className="row between">
            <h2>Prospecting plan</h2>
            <form action={prospectingPlanAction}><SubmitButton className="secondary small">Generate</SubmitButton></form>
          </div>
          <p className="small muted">The Lead Research Agent proposes target segments and permitted sources. It never invents clients or contacts – register real prospects via Lead Management or import from permitted directories.</p>
          {plan ? <details><summary>{plan.title}</summary><pre>{plan.content}</pre></details> : <Empty>No plan yet.</Empty>}
        </div>
        <div className="card">
          <h2>Recent sales agent activity</h2>
          <table>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}><td className="small muted">{fmtDate(l.createdAt)}</td><td className="small">{l.agentKey?.replace("sales.", "")}</td><td className="small">{l.action}</td><td><StatusBadge status={l.status} /></td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
