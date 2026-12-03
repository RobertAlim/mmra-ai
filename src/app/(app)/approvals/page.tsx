import { desc, ne } from "drizzle-orm";
import Link from "next/link";
import { Empty, Flash, PageHeader, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { approvals } from "@/db/schema";
import { pendingApprovals } from "@/lib/approvals";
import { APPROVAL_TYPES, type ApprovalType } from "@/lib/constants";
import { fmtDate } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const pending = await pendingApprovals();
  const decided = await db.query.approvals.findMany({ where: ne(approvals.status, "PENDING"), orderBy: desc(approvals.updatedAt), limit: 50, with: { decidedBy: true } });
  return (
    <>
      <PageHeader title="Approvals" sub="Every external commitment waits here for a human decision" />
      <Flash sp={sp} />
      <div className="card">
        <h2>Pending ({pending.length})</h2>
        {pending.length === 0 ? (
          <Empty>No pending approvals.</Empty>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Request</th>
                <th>Lead</th>
                <th>Requested by</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {pending.map((a) => (
                <tr key={a.id}>
                  <td>
                    <span className={`badge ${["SALES_DEAL", "PROJECT_ACTIVATION"].includes(a.type) ? "bad" : "warn"}`}>{APPROVAL_TYPES[a.type as ApprovalType]}</span>
                  </td>
                  <td>
                    <Link href={`/approvals/${a.id}`}>{a.title}</Link>
                    <div className="small muted">{a.summary}</div>
                  </td>
                  <td>{a.lead ? <Link href={`/sales/leads/${a.lead.id}`}>{a.lead.title}</Link> : "—"}</td>
                  <td className="small">{a.requestedBy}</td>
                  <td className="small muted">{fmtDate(a.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h2>Recently decided</h2>
        <table>
          <tbody>
            {decided.map((a) => (
              <tr key={a.id}>
                <td>
                  <StatusBadge status={a.status} />
                </td>
                <td>
                  <Link href={`/approvals/${a.id}`}>{a.title}</Link>
                </td>
                <td className="small">{a.decidedBy?.email ?? ""}</td>
                <td className="small muted">{a.decisionNote}</td>
                <td className="small muted">{fmtDate(a.decidedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
