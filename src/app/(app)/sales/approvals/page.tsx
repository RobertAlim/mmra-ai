import Link from "next/link";
import { Empty, Flash, PageHeader } from "@/components/ui";
import { pendingApprovals } from "@/lib/approvals";
import { fmtDate } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

const SECTIONS = [
  { type: "SALES_DEAL", title: "Approval 1 – Sales deals", hint: "Approve, reject or request revisions. The AI never finalizes commercial commitments." },
  { type: "PROJECT_ACTIVATION", title: "Approval 2 – Project activation", hint: "The CCTV project workforce stays inactive until you use AUTHORIZE PROJECT." },
  { type: "PROPOSAL_SEND", title: "Proposals waiting to be sent", hint: "" },
  { type: "OUTBOUND_MESSAGE", title: "Customer messages", hint: "Messages held by channel authorization rules." },
  { type: "CAMPAIGN_LAUNCH", title: "Campaign launches", hint: "" },
] as const;

export default async function SalesApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const pending = await pendingApprovals(SECTIONS.map((s) => s.type));
  return (
    <>
      <PageHeader title="Sales Approvals" sub="Owner checkpoints for the Sales & Marketing Department" />
      <Flash sp={sp} />
      {SECTIONS.map((s) => {
        const rows = pending.filter((p) => p.type === s.type);
        return (
          <div className="card" key={s.type}>
            <h2>{s.title} ({rows.length})</h2>
            {s.hint && <p className="small muted">{s.hint}</p>}
            {rows.length === 0 ? <Empty>Nothing pending.</Empty> : (
              <table>
                <tbody>
                  {rows.map((a) => (
                    <tr key={a.id}>
                      <td>
                        {s.type === "PROJECT_ACTIVATION" ? (
                          <Link href={`/sales/handoffs/${a.entityId}`}><b>{a.title}</b></Link>
                        ) : (
                          <Link href={`/approvals/${a.id}`}><b>{a.title}</b></Link>
                        )}
                        <div className="small muted">{a.summary}</div>
                      </td>
                      <td>{a.lead && <Link href={`/sales/leads/${a.lead.id}`}>{a.lead.title}</Link>}</td>
                      <td className="small muted">{a.requestedBy} · {fmtDate(a.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </>
  );
}
