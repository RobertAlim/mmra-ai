import { desc } from "drizzle-orm";
import Link from "next/link";
import { Kanban } from "@/components/Kanban";
import { Flash, PageHeader, StageBadge, StatusBadge, Tabs } from "@/components/ui";
import { db } from "@/db";
import { leads } from "@/db/schema";
import { MANUAL_STAGES, STAGES } from "@/lib/constants";
import { fmtDate, money } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function PipelinePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const view = ["table", "report"].includes(sp.view) ? sp.view : "kanban";
  const all = await db.query.leads.findMany({ with: { company: true, proposals: true }, orderBy: desc(leads.score) });
  const value = (l: (typeof all)[number]) => {
    const p = l.proposals.filter((x) => x.status !== "SUPERSEDED").sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    return p?.subtotal ?? l.estimatedValue ?? 0;
  };
  const showClosed = sp.closed === "1";

  const columns = STAGES.filter((s) => showClosed || !["WON", "LOST", "DISQUALIFIED"].includes(s.key)).map((s) => {
    const items = all.filter((l) => l.stage === s.key);
    return {
      key: s.key,
      label: s.label,
      locked: !MANUAL_STAGES.includes(s.key),
      total: money(items.reduce((a, l) => a + value(l), 0)),
      cards: items.map((l) => ({ id: l.id, title: l.title, company: l.company?.name ?? "", score: l.score, priority: l.priority, value: value(l) ? money(value(l)) : "" })),
    };
  });

  return (
    <>
      <PageHeader title="Sales Pipeline" sub="Drag leads between open stages. Locked stages are set only by approvals and AUTHORIZE PROJECT.">
        <Link className="btn secondary" href={`/sales/pipeline?view=${view}${showClosed ? "" : "&closed=1"}`}>{showClosed ? "Hide closed" : "Show won/lost"}</Link>
      </PageHeader>
      <Flash sp={sp} />
      <Tabs
        active={view}
        items={[
          { key: "kanban", label: "Kanban", href: "/sales/pipeline" },
          { key: "table", label: "Table", href: "/sales/pipeline?view=table" },
          { key: "report", label: "Report", href: "/sales/pipeline?view=report" },
        ]}
      />
      {view === "kanban" && <Kanban columns={columns} />}
      {view === "table" && (
        <div className="card">
          <table>
            <thead><tr><th>Lead</th><th>Company</th><th>Stage</th><th>Since</th><th className="num">Score</th><th>Priority</th><th className="num">Value</th><th>Next follow-up</th></tr></thead>
            <tbody>
              {all.filter((l) => showClosed || !["WON", "LOST", "DISQUALIFIED"].includes(l.stage)).map((l) => (
                <tr key={l.id}>
                  <td><Link href={`/sales/leads/${l.id}`}>{l.title}</Link></td>
                  <td>{l.company?.name}</td>
                  <td><StageBadge stage={l.stage} /></td>
                  <td className="small">{fmtDate(l.stageChangedAt, false)}</td>
                  <td className="num">{l.score}</td>
                  <td><StatusBadge status={l.priority} /></td>
                  <td className="num">{money(value(l))}</td>
                  <td className="small">{fmtDate(l.nextFollowUpAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {view === "report" && (
        <div className="card">
          <table>
            <thead><tr><th>Stage</th><th className="num">Leads</th><th className="num">% of total</th><th className="num">Value (ex VAT)</th><th className="num">Avg. days in stage</th></tr></thead>
            <tbody>
              {STAGES.map((s) => {
                const items = all.filter((l) => l.stage === s.key);
                const days = items.length ? items.reduce((a, l) => a + (Date.now() - l.stageChangedAt.getTime()) / 86_400_000, 0) / items.length : 0;
                return (
                  <tr key={s.key}>
                    <td><StageBadge stage={s.key} /></td>
                    <td className="num">{items.length}</td>
                    <td className="num">{all.length ? ((items.length / all.length) * 100).toFixed(1) : "0.0"}%</td>
                    <td className="num">{money(items.reduce((a, l) => a + value(l), 0))}</td>
                    <td className="num">{days.toFixed(1)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
