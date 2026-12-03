import { and, desc, eq, ilike, isNull, or, type SQL } from "drizzle-orm";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Empty, Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { clients, projects, users } from "@/db/schema";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { PROJECT_STATUS, PROJECT_STATUSES } from "@/lib/projects";
import { fmtDate } from "@/lib/util";

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const conds: SQL[] = [isNull(projects.deletedAt)];
  if (!hasPermission(user, "projects.view")) conds.push(eq(projects.assignedTechnicianId, user.id));
  if (sp.status) conds.push(eq(projects.status, sp.status));
  if (sp.q) conds.push(or(ilike(projects.name, `%${sp.q}%`), ilike(projects.code, `%${sp.q}%`), ilike(clients.name, `%${sp.q}%`))!);
  const rows = await db
    .select({ p: projects, client: clients, tech: users })
    .from(projects)
    .leftJoin(clients, eq(projects.clientId, clients.id))
    .leftJoin(users, eq(projects.assignedTechnicianId, users.id))
    .where(and(...conds))
    .orderBy(desc(projects.updatedAt))
    .limit(300);

  return (
    <>
      <PageHeader title="Projects" sub={hasPermission(user, "projects.view") ? "Every CCTV project from planning to completion" : "Projects assigned to you"}>
        {hasPermission(user, "projects.manage") && (
          <Button asChild><Link href="/projects/new" style={{ textDecoration: "none" }}>New project</Link></Button>
        )}
      </PageHeader>
      <Flash sp={sp} />
      <form className="card row">
        <input name="q" placeholder="Search code, name or client" defaultValue={sp.q} style={{ maxWidth: 300 }} />
        <select name="status" defaultValue={sp.status ?? ""} style={{ maxWidth: 240 }}>
          <option value="">All statuses</option>
          {PROJECT_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <button type="submit">Filter</button>
      </form>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <Empty>No projects found.</Empty>
        ) : (
          <table>
            <thead>
              <tr><th>Code</th><th>Client</th><th>Project</th><th>Location</th><th>Technician</th><th>Status</th><th>Progress</th><th>Updated</th></tr>
            </thead>
            <tbody>
              {rows.map(({ p, client, tech }) => (
                <tr key={p.id}>
                  <td><Link href={`/projects/${p.id}`}><b>{p.code}</b></Link></td>
                  <td>{client?.name ?? "—"}</td>
                  <td>{p.name}<div className="small muted">{p.establishmentType}</div></td>
                  <td className="small">{p.location || "—"}</td>
                  <td className="small">{tech?.name ?? "—"}</td>
                  <td><Badge variant={p.status === "IN_PROGRESS" ? "blue" : p.status === "COMPLETED" ? "green" : p.status === "CANCELLED" ? "gray" : "default"}>{PROJECT_STATUS[p.status]?.label ?? p.status}</Badge></td>
                  <td style={{ minWidth: 120 }}><Progress value={PROJECT_STATUS[p.status]?.progress ?? 0} /></td>
                  <td className="small muted">{fmtDate(p.updatedAt, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
