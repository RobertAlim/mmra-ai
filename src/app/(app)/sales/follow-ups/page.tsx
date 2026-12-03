import { asc, desc, eq, ne } from "drizzle-orm";
import Link from "next/link";
import { cancelFollowUpAction } from "@/app/actions/sales";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader, Stat, StatusBadge, Tabs } from "@/components/ui";
import { db } from "@/db";
import { followUps } from "@/db/schema";
import { getSetting } from "@/lib/settings";
import { followUpStats } from "@/lib/sales/followups";
import { fmtDate, pct } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function FollowUpsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const tab = sp.tab === "history" ? "history" : "pending";
  const [rows, cfg, stats] = await Promise.all([
    db.query.followUps.findMany({
      where: tab === "pending" ? eq(followUps.status, "PENDING") : ne(followUps.status, "PENDING"),
      orderBy: tab === "pending" ? asc(followUps.dueAt) : desc(followUps.updatedAt),
      limit: 300,
      with: { lead: true },
    }),
    getSetting("followups"),
    followUpStats(),
  ]);
  const count = (s: string) => stats.byStatus.filter((r) => r.status === s).reduce((a, b) => a + b.n, 0);
  return (
    <>
      <PageHeader title="Follow-ups" sub={`Intervals ${cfg.intervalsDays.join("/")} days · max ${cfg.maxAttempts} attempts · proposal reminders at ${cfg.proposalReminderDays.join("/")} days`}>
        <Link className="btn secondary" href="/settings?tab=comms">Configure</Link>
      </PageHeader>
      <Flash sp={sp} />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Pending" value={count("PENDING")} />
        <Stat label="Follow-up messages sent" value={stats.sent} />
        <Stat label="Replies after follow-up" value={stats.replied} hint={`${pct(stats.responseRate)} response rate`} />
        <Stat label="Stopped (reply/decline/opt-out)" value={count("CANCELLED")} />
      </div>
      <Tabs active={tab} items={[{ key: "pending", label: "Scheduled", href: "/sales/follow-ups" }, { key: "history", label: "History", href: "/sales/follow-ups?tab=history" }]} />
      <div className="card">
        {rows.length === 0 ? <Empty>Nothing here.</Empty> : (
          <table>
            <thead><tr><th>Due</th><th>Lead</th><th>Type</th><th>Channel</th><th>Status</th><th>Outcome</th><th></th></tr></thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.id}>
                  <td className="small">{fmtDate(f.dueAt)}</td>
                  <td><Link href={`/sales/leads/${f.lead.id}`}>{f.lead.title}</Link></td>
                  <td className="small">{f.kind.replaceAll("_", " ").toLowerCase()} #{f.attempt}{f.note && ` – ${f.note}`}</td>
                  <td className="small">{f.channel}</td>
                  <td><StatusBadge status={f.status} /></td>
                  <td className="small muted">{f.outcome}</td>
                  <td>
                    {f.status === "PENDING" && (
                      <form action={cancelFollowUpAction}>
                        <input type="hidden" name="followUpId" value={f.id} />
                        <input type="hidden" name="back" value="/sales/follow-ups" />
                        <SubmitButton className="secondary small">Cancel</SubmitButton>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
