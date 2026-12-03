import { and, desc, eq, type SQL } from "drizzle-orm";
import { Flash, PageHeader, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { aiAgents, agentExecutions } from "@/db/schema";
import { fmtDate } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function LogsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const conds: SQL[] = [];
  if (sp.agent) conds.push(eq(agentExecutions.agentKey, sp.agent));
  if (sp.status) conds.push(eq(agentExecutions.status, sp.status));
  if (sp.entity) conds.push(eq(agentExecutions.entityId, sp.entity));
  const [rows, agents] = await Promise.all([
    db.query.agentExecutions.findMany({ where: conds.length ? and(...conds) : undefined, orderBy: desc(agentExecutions.createdAt), limit: 500 }),
    db.select({ key: aiAgents.key, name: aiAgents.name }).from(aiAgents),
  ]);
  return (
    <>
      <PageHeader title="Execution logs" sub="Every agent run, communication decision and approval action" />
      <Flash sp={sp} />
      <form className="card row">
        <select name="agent" defaultValue={sp.agent ?? ""} style={{ width: 260 }}>
          <option value="">All agents & system</option>
          {agents.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
        </select>
        <select name="status" defaultValue={sp.status ?? ""} style={{ width: 160 }}>
          <option value="">Any status</option>
          {["SUCCESS", "FAILED", "SKIPPED", "BLOCKED"].map((s) => <option key={s}>{s}</option>)}
        </select>
        <button type="submit">Filter</button>
      </form>
      <div className="card">
        <table>
          <thead><tr><th>Time</th><th>Agent</th><th>Action</th><th>Status</th><th>Detail</th><th>Entity</th><th className="num">ms</th></tr></thead>
          <tbody>
            {rows.map((l) => (
              <tr key={l.id}>
                <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(l.createdAt)}</td>
                <td className="small">{l.agentKey ?? "system"}</td>
                <td className="small">{l.action}</td>
                <td><StatusBadge status={l.status} /></td>
                <td className="small"><pre>{l.detail.slice(0, 600)}</pre></td>
                <td className="small muted">{l.entityType ? `${l.entityType}:${l.entityId?.slice(0, 8)}` : ""}</td>
                <td className="num small">{l.durationMs ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
