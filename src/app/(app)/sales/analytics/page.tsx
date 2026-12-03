import Link from "next/link";
import { Flash, PageHeader, Stat, StageBadge, Tabs } from "@/components/ui";
import { getSetting } from "@/lib/settings";
import { aiCostPerEntity, salesAnalytics } from "@/lib/sales/analytics";
import { campaignPerformance } from "@/lib/sales/campaigns";
import { SOURCE_LABEL } from "@/lib/constants";
import { money, pct } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const range = ["30", "90", "365"].includes(sp.range) ? Number(sp.range) : undefined;
  const [a, ai, camps, aiCfg] = await Promise.all([salesAnalytics(range), aiCostPerEntity(), campaignPerformance(), getSetting("ai")]);
  const c = (n: number) => `${aiCfg.costCurrency} ${Number(n).toFixed(4)}`;
  return (
    <>
      <PageHeader title="Sales Analytics" sub="All figures computed from CRM records – no estimates or simulated data" />
      <Flash sp={sp} />
      <Tabs
        active={range ? String(range) : "all"}
        items={[
          { key: "30", label: "30 days", href: "/sales/analytics?range=30" },
          { key: "90", label: "90 days", href: "/sales/analytics?range=90" },
          { key: "365", label: "12 months", href: "/sales/analytics?range=365" },
          { key: "all", label: "All time", href: "/sales/analytics" },
        ]}
      />
      <div className="grid g6" style={{ marginBottom: 16 }}>
        <Stat label="Total leads" value={a.totals.leads} />
        <Stat label="Contacted" value={a.totals.contacted} hint={`${pct(a.conversion.leadToContacted)} of leads`} />
        <Stat label="Qualified" value={a.totals.qualified} hint={`${pct(a.conversion.contactedToQualified)} of contacted`} />
        <Stat label="Proposals generated" value={a.totals.proposals} hint={`${a.totals.proposalsSent} sent`} />
        <Stat label="Deals awaiting approval" value={a.totals.awaitingApproval} />
        <Stat label="Deals approved" value={a.totals.dealsApproved} />
        <Stat label="Won" value={a.totals.won} />
        <Stat label="Lost" value={a.totals.lost} />
        <Stat label="Win rate" value={pct(a.conversion.winRate)} hint="won ÷ (won + lost)" />
        <Stat label="Approved sales revenue" value={money(a.revenue.approvedRevenue)} hint="ex VAT" />
        <Stat label="Expected gross profit" value={money(a.revenue.approvedProfit)} />
        <Stat label="Open pipeline" value={money(a.revenue.pipelineRevenue)} hint={`GP ${money(a.revenue.pipelineProfit)}`} />
      </div>

      <div className="grid g2">
        <div className="card">
          <h2>Conversion funnel</h2>
          <table>
            <tbody>
              <tr><td>Lead → contacted</td><td className="num">{pct(a.conversion.leadToContacted)}</td></tr>
              <tr><td>Contacted → qualified</td><td className="num">{pct(a.conversion.contactedToQualified)}</td></tr>
              <tr><td>Qualified → proposal</td><td className="num">{pct(a.conversion.qualifiedToProposal)}</td></tr>
              <tr><td>Proposal sent → won</td><td className="num">{pct(a.conversion.proposalToWon)}</td></tr>
            </tbody>
          </table>
          <h3 style={{ marginTop: 14 }}>Leads by source</h3>
          <table><tbody>{Object.entries(a.bySource).map(([k, v]) => <tr key={k}><td>{SOURCE_LABEL[k] ?? k}</td><td className="num">{v}</td></tr>)}</tbody></table>
        </div>
        <div className="card">
          <h2>Pipeline by stage</h2>
          <table><tbody>{Object.entries(a.byStage).filter(([, v]) => v > 0).map(([k, v]) => <tr key={k}><td><StageBadge stage={k} /></td><td className="num">{v}</td></tr>)}</tbody></table>
          <h3 style={{ marginTop: 14 }}>Follow-up performance</h3>
          <table>
            <tbody>
              <tr><td>Follow-up messages sent</td><td className="num">{a.followUps.sent}</td></tr>
              <tr><td>Customer replied afterwards</td><td className="num">{a.followUps.replied}</td></tr>
              <tr><td>Response rate</td><td className="num">{pct(a.followUps.responseRate)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h2>Marketing campaign performance</h2>
        <table>
          <thead><tr><th>Campaign</th><th>Channel</th><th className="num">Sent</th><th className="num">Leads</th><th className="num">Qualified</th><th className="num">Proposals</th><th className="num">Won</th><th className="num">Won value</th><th className="num">Spend</th><th className="num">AI cost</th></tr></thead>
          <tbody>
            {camps.map((p) => (
              <tr key={p.campaign.id}>
                <td><Link href={`/sales/campaigns/${p.campaign.id}`}>{p.campaign.name}</Link></td>
                <td>{p.campaign.channel}</td><td className="num">{p.messagesSent}</td><td className="num">{p.leads}</td><td className="num">{p.qualified}</td><td className="num">{p.proposals}</td><td className="num">{p.won}</td>
                <td className="num">{money(p.wonValue)}</td><td className="num">{money(p.campaign.spend)}</td><td className="num">{c(p.aiCost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid g3">
        <div className="card">
          <h2>AI API expenditure</h2>
          <dl className="kv">
            <dt>Total</dt><dd>{c(a.ai.cost)}</dd>
            <dt>Sales department</dt><dd>{c(a.ai.salesCost)}</dd>
            <dt>Calls</dt><dd>{a.ai.calls}</dd>
            <dt>Unpriced calls</dt><dd>{a.ai.unpricedCalls} {a.ai.unpricedCalls > 0 && <Link href="/workforce/costs">set prices</Link>}</dd>
          </dl>
        </div>
        <div className="card">
          <h2>AI cost per deal</h2>
          <table><tbody>{ai.perDeal.slice(0, 15).map((r) => <tr key={r.leadId}><td><Link href={`/sales/leads/${r.leadId}`}>{r.title}</Link></td><td className="num">{c(r.cost)}</td></tr>)}</tbody></table>
        </div>
        <div className="card">
          <h2>AI cost per lead</h2>
          <table><tbody>{ai.perLead.slice(0, 15).map((r) => <tr key={r.leadId}><td><Link href={`/sales/leads/${r.leadId}`}>{r.title}</Link></td><td className="num">{c(r.cost)}</td></tr>)}</tbody></table>
        </div>
      </div>
    </>
  );
}
