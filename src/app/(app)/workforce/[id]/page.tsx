import { desc, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { runAgentAction, updateAgentAction } from "@/app/actions/workforce";
import { SubmitButton } from "@/components/SubmitButton";
import { Flash, PageHeader, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { aiAgents, agentExecutions } from "@/db/schema";
import { AGENT_PERMISSIONS, AGENT_TOOLS, MODEL_TIERS } from "@/lib/constants";
import { fmtDate, parseJson } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function AgentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const a = await db.query.aiAgents.findFirst({ where: eq(aiAgents.id, id) });
  if (!a) notFound();
  const perms = parseJson<string[]>(a.permissions, []);
  const tools = parseJson<string[]>(a.tools, []);
  const days = parseJson<number[]>(a.workingDays, []);
  const logs = await db.query.agentExecutions.findMany({ where: eq(agentExecutions.agentKey, a.key), orderBy: desc(agentExecutions.createdAt), limit: 30 });

  return (
    <>
      <PageHeader title={a.name} sub={`${a.key} · ${a.department}${a.supervisorKey ? ` · reports to ${a.supervisorKey}` : ""}`}>
        {a.scheduleEnabled && (
          <form action={runAgentAction}>
            <input type="hidden" name="agentId" value={a.id} />
            <SubmitButton className="secondary">Run now</SubmitButton>
          </form>
        )}
      </PageHeader>
      <Flash sp={sp} />
      <form action={updateAgentAction}>
        <input type="hidden" name="agentId" value={a.id} />
        <div className="grid g2">
          <div className="card">
            <h2>Profile & instructions</h2>
            <div className="field"><label>Name</label><input name="name" defaultValue={a.name} /></div>
            <div className="field"><label>Role</label><input name="role" defaultValue={a.role} /></div>
            <div className="field"><label>Instructions (system prompt)</label><textarea name="instructions" rows={16} defaultValue={a.instructions} /></div>
            <label className="check"><input type="checkbox" name="active" defaultChecked={a.active} /> Active</label>
          </div>
          <div>
            <div className="card">
              <h2>Permissions</h2>
              <div className="checks">
                {AGENT_PERMISSIONS.map((p) => (
                  <label key={p.key} className="check"><input type="checkbox" name={`perm:${p.key}`} defaultChecked={perms.includes(p.key)} /> {p.label}</label>
                ))}
              </div>
            </div>
            <div className="card">
              <h2>Tools</h2>
              <div className="checks">
                {AGENT_TOOLS.map((t) => (
                  <label key={t.key} className="check"><input type="checkbox" name={`tool:${t.key}`} defaultChecked={tools.includes(t.key)} /> {t.label}</label>
                ))}
              </div>
            </div>
            <div className="card">
              <h2>Model & schedule</h2>
              <div className="grid g2">
                <div className="field">
                  <label>Default model tier</label>
                  <select name="modelTier" defaultValue={a.modelTier}>{MODEL_TIERS.map((t) => <option key={t}>{t}</option>)}</select>
                  <div className="small muted">Purpose-specific tiers in Settings → AI take precedence.</div>
                </div>
                <div className="field"><label>Model override (optional)</label><input name="model" defaultValue={a.model ?? ""} placeholder="e.g. gpt-5-mini – blank uses the tier" /></div>
                <div className="field"><label>Max retries per task</label><input type="number" name="maxRetries" defaultValue={a.maxRetries} min={0} max={5} /></div>
                <div className="field"><label>Batch size per run</label><input type="number" name="batchSize" defaultValue={a.batchSize} min={1} max={100} /></div>
                <div className="field"><label>Run every (minutes)</label><input type="number" name="runEveryMinutes" defaultValue={a.runEveryMinutes} min={5} /></div>
                <div className="field"><label className="check" style={{ marginTop: 22 }}><input type="checkbox" name="scheduleEnabled" defaultChecked={a.scheduleEnabled} /> Run on schedule</label></div>
                <div className="field"><label>Work start</label><input name="workStart" defaultValue={a.workStart} placeholder="08:00" /></div>
                <div className="field"><label>Work end</label><input name="workEnd" defaultValue={a.workEnd} placeholder="18:00" /></div>
              </div>
              <label>Working days</label>
              <div className="row">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => (
                  <label key={d} className="check"><input type="checkbox" name={`day:${i}`} defaultChecked={days.includes(i)} /> {d}</label>
                ))}
              </div>
            </div>
            <SubmitButton>Save agent</SubmitButton>
          </div>
        </div>
      </form>
      <div className="card" style={{ marginTop: 16 }}>
        <h2>Recent executions</h2>
        <table>
          <tbody>
            {logs.map((l) => (
              <tr key={l.id}><td className="small muted">{fmtDate(l.createdAt)}</td><td className="small">{l.action}</td><td><StatusBadge status={l.status} /></td><td className="small">{l.detail.slice(0, 300)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
