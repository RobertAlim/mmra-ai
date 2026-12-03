import { asc } from "drizzle-orm";
import Link from "next/link";
import { runAgentAction, tickAction } from "@/app/actions/workforce";
import { SubmitButton } from "@/components/SubmitButton";
import { Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { aiAgents } from "@/db/schema";
import { aiConfigured } from "@/lib/ai/provider";
import { fmtDate, parseJson } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

const DEPT: Record<string, string> = {
  CORE: "Core CCTV workflow agents",
  EXECUTIVE: "Executive",
  SALES: "Sales & Marketing Department",
  CCTV: "CCTV Department",
  CCTV_PROJECT: "CCTV Project Workforce (activated only by AUTHORIZE PROJECT)",
};

export default async function WorkforcePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const agents = await db.query.aiAgents.findMany({ orderBy: asc(aiAgents.createdAt) });
  const groups = Object.keys(DEPT).map((d) => ({ d, list: agents.filter((a) => a.department === d) }));
  return (
    <>
      <PageHeader title="AI Employees" sub="Configure instructions, permissions, tools, model tier and working schedules">
        <form action={tickAction}>
          <input type="hidden" name="back" value="/workforce" />
          <SubmitButton className="secondary">Run scheduler tick now</SubmitButton>
        </form>
      </PageHeader>
      <Flash sp={sp} />
      {!aiConfigured() && <div className="notice">AI provider key missing in .env – agents cannot run.</div>}
      {groups.map(({ d, list }) => (
        <div className="card" key={d}>
          <h2>{DEPT[d]}</h2>
          <table>
            <thead><tr><th>Agent</th><th>Role</th><th>Tier</th><th>Schedule</th><th>Last run</th><th>Next run</th><th></th></tr></thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link href={`/workforce/${a.id}`}><b>{a.name}</b></Link>
                    <div className="small">{a.active ? <span className="badge ok">active</span> : <span className="badge mute">inactive</span>}</div>
                  </td>
                  <td className="small">{a.role}</td>
                  <td><span className="badge">{a.modelTier.toLowerCase()}</span></td>
                  <td className="small">
                    {a.scheduleEnabled ? `every ${a.runEveryMinutes} min, ${a.workStart}–${a.workEnd}, days ${parseJson<number[]>(a.workingDays, []).map((x) => "SMTWTFS"[x]).join("")}` : "on demand"}
                  </td>
                  <td className="small muted">{fmtDate(a.lastRunAt)}</td>
                  <td className="small muted">{a.scheduleEnabled ? fmtDate(a.nextRunAt) : "—"}</td>
                  <td>
                    {a.scheduleEnabled && a.active && (
                      <form action={runAgentAction}>
                        <input type="hidden" name="agentId" value={a.id} />
                        <input type="hidden" name="back" value="/workforce" />
                        <SubmitButton className="secondary small">Run now</SubmitButton>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </>
  );
}
