import { asc, desc, inArray } from "drizzle-orm";
import Link from "next/link";
import { createTaskAction, updateTaskAction } from "@/app/actions/workforce";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader, StatusBadge, Tabs } from "@/components/ui";
import { db } from "@/db";
import { tasks } from "@/db/schema";
import { fmtDate } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const view = sp.view === "done" ? "done" : "open";
  const rows = await db.query.tasks.findMany({
    where: view === "open" ? inArray(tasks.status, ["OPEN", "IN_PROGRESS"]) : inArray(tasks.status, ["DONE", "CANCELLED"]),
    orderBy: view === "open" ? [asc(tasks.dueAt), desc(tasks.createdAt)] : desc(tasks.updatedAt),
    with: { lead: true, project: true },
    limit: 300,
  });
  return (
    <>
      <PageHeader title="Tasks" sub="Work items created by AI agents, approvals and staff" />
      <Flash sp={sp} />
      <Tabs items={[{ key: "open", label: "Open", href: "/tasks" }, { key: "done", label: "Completed", href: "/tasks?view=done" }]} active={view} />
      <div className="card">
        {rows.length === 0 ? (
          <Empty>No tasks.</Empty>
        ) : (
          <table>
            <thead>
              <tr><th>Task</th><th>Priority</th><th>Related</th><th>Assignee</th><th>Due</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td>
                    <b>{t.title}</b>
                    {t.description && <div className="small muted"><pre>{t.description.slice(0, 400)}</pre></div>}
                    <div className="small muted">by {t.createdBy} · {fmtDate(t.createdAt)}</div>
                  </td>
                  <td><StatusBadge status={t.priority} /></td>
                  <td className="small">
                    {t.lead && <Link href={`/sales/leads/${t.lead.id}`}>{t.lead.title}</Link>}
                    {t.project && <Link href={`/cctv/projects/${t.project.id}`}>{t.project.code}</Link>}
                  </td>
                  <td className="small">{t.assignedToOwner ? "Owner" : t.assigneeAgentKey ?? "Staff"}</td>
                  <td className="small">{fmtDate(t.dueAt, false)}</td>
                  <td><StatusBadge status={t.status} /></td>
                  <td>
                    {view === "open" && (
                      <form action={updateTaskAction} className="row">
                        <input type="hidden" name="taskId" value={t.id} />
                        <input type="hidden" name="back" value="/tasks" />
                        <SubmitButton className="ok small" name="status" value="DONE">Done</SubmitButton>
                        <SubmitButton className="secondary small" name="status" value="CANCELLED">Cancel</SubmitButton>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h2>New task</h2>
        <form action={createTaskAction} className="grid g4">
          <input type="hidden" name="back" value="/tasks" />
          <div><label>Title</label><input name="title" required /></div>
          <div><label>Priority</label><select name="priority" defaultValue="NORMAL"><option>LOW</option><option>NORMAL</option><option>HIGH</option><option>URGENT</option></select></div>
          <div><label>Department</label><select name="department"><option>SALES</option><option>CCTV</option><option>CCTV_PROJECT</option><option>EXECUTIVE</option></select></div>
          <div><label>Due</label><input type="date" name="dueAt" /></div>
          <div style={{ gridColumn: "1 / -1" }}><label>Description</label><textarea name="description" rows={2} /></div>
          <div><SubmitButton>Create task</SubmitButton></div>
        </form>
      </div>
    </>
  );
}

export const dynamic = "force-dynamic";
