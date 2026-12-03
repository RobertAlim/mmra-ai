import { and, asc, count, desc, eq, ilike, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import Link from "next/link";
import { alias } from "drizzle-orm/pg-core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Empty, Flash, PageHeader, Tabs } from "@/components/ui";
import { db } from "@/db";
import { clients, projects, users } from "@/db/schema";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { PROJECT_STATUS, PROJECT_STATUSES } from "@/lib/projects";
import { usersWithRole } from "@/lib/users";
import { fmtDate } from "@/lib/util";

const PRIORITY_BADGE: Record<string, "gray" | "yellow" | "red" | "default"> = { LOW: "gray", NORMAL: "default", HIGH: "yellow", URGENT: "red" };

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const view = sp.view === "board" ? "board" : "table";
  const seeAll = hasPermission(user, "projects.view");
  const archived = sp.archived === "1" && hasPermission(user, "projects.manage");

  const conds: SQL[] = [archived ? isNotNull(projects.deletedAt) : isNull(projects.deletedAt)];
  if (!seeAll) conds.push(eq(projects.assignedTechnicianId, user.id));
  if (sp.status) conds.push(eq(projects.status, sp.status));
  if (sp.tech === "none") conds.push(isNull(projects.assignedTechnicianId));
  else if (sp.tech) conds.push(eq(projects.assignedTechnicianId, sp.tech));
  if (sp.priority) conds.push(eq(projects.priority, sp.priority));
  if (sp.q) conds.push(or(ilike(projects.name, `%${sp.q}%`), ilike(projects.code, `%${sp.q}%`), ilike(clients.name, `%${sp.q}%`), ilike(projects.location, `%${sp.q}%`))!);

  const tech = alias(users, "tech");
  const [rows, techs, statusCounts] = await Promise.all([
    db
      .select({ p: projects, client: clients, tech })
      .from(projects)
      .leftJoin(clients, eq(projects.clientId, clients.id))
      .leftJoin(tech, eq(projects.assignedTechnicianId, tech.id))
      .where(and(...conds))
      .orderBy(desc(projects.updatedAt))
      .limit(500),
    seeAll ? usersWithRole("TECHNICIAN") : Promise.resolve([]),
    db
      .select({ status: projects.status, n: count() })
      .from(projects)
      .where(and(isNull(projects.deletedAt), seeAll ? undefined : eq(projects.assignedTechnicianId, user.id)))
      .groupBy(projects.status)
      .orderBy(asc(projects.status)),
  ]);
  const qs = (extra: Record<string, string>) => {
    const u = new URLSearchParams(Object.entries({ ...sp, ...extra }).filter(([k, v]) => v && k !== "ok" && k !== "error"));
    return `/projects?${u.toString()}`;
  };

  return (
    <>
      <PageHeader title="Projects" sub={seeAll ? "Every CCTV project from planning to completion" : "Projects assigned to you"}>
        {hasPermission(user, "projects.manage") && <Button asChild><Link href="/projects/new" style={{ textDecoration: "none" }}>New project</Link></Button>}
      </PageHeader>
      <Flash sp={sp} />

      <div className="row" style={{ marginBottom: 12 }}>
        <Link href={qs({ status: "" })} className={`badge ${!sp.status ? "" : "mute"}`} style={{ textDecoration: "none" }}>All {statusCounts.reduce((a, b) => a + b.n, 0)}</Link>
        {PROJECT_STATUSES.filter((s) => statusCounts.some((c) => c.status === s.key)).map((s) => (
          <Link key={s.key} href={qs({ status: s.key })} className={`badge ${sp.status === s.key ? "" : "mute"}`} style={{ textDecoration: "none" }}>
            {s.label} {statusCounts.find((c) => c.status === s.key)?.n}
          </Link>
        ))}
      </div>

      <form className="card row">
        <input name="q" placeholder="Search code, name, client or location" defaultValue={sp.q} style={{ maxWidth: 280 }} />
        <select name="status" defaultValue={sp.status ?? ""} style={{ maxWidth: 200 }}>
          <option value="">All statuses</option>
          {PROJECT_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        {seeAll && (
          <select name="tech" defaultValue={sp.tech ?? ""} style={{ maxWidth: 200 }}>
            <option value="">Any technician</option>
            <option value="none">Unassigned</option>
            {techs.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
        <select name="priority" defaultValue={sp.priority ?? ""} style={{ maxWidth: 150 }}>
          <option value="">Any priority</option>
          {["URGENT", "HIGH", "NORMAL", "LOW"].map((x) => <option key={x}>{x}</option>)}
        </select>
        {hasPermission(user, "projects.manage") && <label className="check"><input type="checkbox" name="archived" value="1" defaultChecked={archived} /> Archived</label>}
        <input type="hidden" name="view" value={view} />
        <button type="submit">Filter</button>
      </form>

      <Tabs active={view} items={[{ key: "table", label: "Table", href: qs({ view: "table" }) }, { key: "board", label: "Board", href: qs({ view: "board" }) }]} />

      {rows.length === 0 ? (
        <div className="card"><Empty>No projects found.</Empty></div>
      ) : view === "table" ? (
        <div className="card overflow-x-auto">
          <table>
            <thead><tr><th>Code</th><th>Client</th><th>Project</th><th>Location</th><th>Technician</th><th>Priority</th><th>Status</th><th>Progress</th><th>Updated</th></tr></thead>
            <tbody>
              {rows.map(({ p, client, tech: t }) => (
                <tr key={p.id}>
                  <td style={{ whiteSpace: "nowrap" }}><Link href={`/projects/${p.id}`}><b>{p.code}</b></Link></td>
                  <td>{client?.name ?? "—"}</td>
                  <td>{p.name}<div className="small muted">{p.establishmentType}</div></td>
                  <td className="small">{p.location || "—"}</td>
                  <td className="small">{t?.name ?? <span className="muted">Unassigned</span>}</td>
                  <td><Badge variant={PRIORITY_BADGE[p.priority] ?? "default"}>{p.priority.toLowerCase()}</Badge></td>
                  <td><Badge variant={p.status === "IN_PROGRESS" ? "blue" : p.status === "COMPLETED" ? "green" : p.status === "CANCELLED" ? "gray" : "default"}>{PROJECT_STATUS[p.status]?.label ?? p.status}</Badge></td>
                  <td style={{ minWidth: 110 }}><Progress value={PROJECT_STATUS[p.status]?.progress ?? 0} /></td>
                  <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(p.updatedAt, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="kanban">
          {PROJECT_STATUSES.filter((s) => s.key !== "CANCELLED" || sp.status === "CANCELLED").map((s) => {
            const items = rows.filter((r) => r.p.status === s.key);
            return (
              <div key={s.key} className="kcol">
                <h3><span>{s.label}</span><span className="muted">{items.length}</span></h3>
                {items.map(({ p, client, tech: t }) => (
                  <Link key={p.id} href={`/projects/${p.id}`} className="kcard block" style={{ textDecoration: "none", color: "inherit", cursor: "pointer" }}>
                    <div className="t">{p.code}</div>
                    <div>{p.name}</div>
                    <div className="muted">{client?.name ?? "No client"}</div>
                    <div className="row between" style={{ marginTop: 4 }}>
                      <Badge variant={PRIORITY_BADGE[p.priority] ?? "default"}>{p.priority.toLowerCase()}</Badge>
                      <span className="muted">{t?.name ?? "unassigned"}</span>
                    </div>
                  </Link>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
