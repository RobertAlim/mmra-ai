import { and, desc, eq, ilike, type SQL } from "drizzle-orm";
import { Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { enforceRoute } from "@/lib/auth";
import { fmtDate } from "@/lib/util";

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const conds: SQL[] = [];
  if (sp.action) conds.push(ilike(auditLogs.action, `${sp.action}%`));
  if (sp.actor) conds.push(eq(auditLogs.actorType, sp.actor));
  const rows = await db.query.auditLogs.findMany({ where: conds.length ? and(...conds) : undefined, orderBy: desc(auditLogs.createdAt), limit: 500 });
  return (
    <>
      <PageHeader title="Audit log" sub="Sign-ins, approvals, price changes, project changes and user administration" />
      <Flash sp={sp} />
      <form className="card row">
        <input name="action" placeholder="Action prefix, e.g. pricing." defaultValue={sp.action} style={{ maxWidth: 260 }} />
        <select name="actor" defaultValue={sp.actor ?? ""} style={{ maxWidth: 180 }}>
          <option value="">Any actor</option>
          {["USER", "AGENT", "SYSTEM", "PUBLIC"].map((a) => <option key={a}>{a}</option>)}
        </select>
        <button type="submit">Filter</button>
      </form>
      <div className="card overflow-x-auto">
        <table>
          <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>Detail</th><th>IP</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(r.createdAt)}</td>
                <td className="small">{r.actorLabel || r.actorType}</td>
                <td className="small"><b>{r.action}</b></td>
                <td className="small muted">{r.entityType ? `${r.entityType}:${r.entityId?.slice(0, 8)}` : ""}</td>
                <td className="small"><pre>{r.detail.slice(0, 400)}</pre></td>
                <td className="small muted">{r.ip}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
