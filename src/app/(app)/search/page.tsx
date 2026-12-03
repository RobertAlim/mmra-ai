import { and, eq, ilike, isNull, or } from "drizzle-orm";
import Link from "next/link";
import { Empty, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { clients, leads, projects } from "@/db/schema";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { PROJECT_STATUS } from "@/lib/projects";
import { STAGE_LABEL } from "@/lib/constants";

export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const q = ((await searchParams).q ?? "").trim().slice(0, 100);
  const like = `%${q}%`;
  const canAllProjects = hasPermission(user, "projects.view");
  const [projRows, leadRows, clientRows] = q
    ? await Promise.all([
        hasPermission(user, "projects.view", "projects.view_assigned")
          ? db.query.projects.findMany({
              where: and(isNull(projects.deletedAt), or(ilike(projects.code, like), ilike(projects.name, like), ilike(projects.location, like)), canAllProjects ? undefined : eq(projects.assignedTechnicianId, user.id)),
              limit: 20,
            })
          : [],
        hasPermission(user, "leads.view") ? db.query.leads.findMany({ where: and(isNull(leads.deletedAt), ilike(leads.title, like)), limit: 20 }) : [],
        hasPermission(user, "clients.view") ? db.query.clients.findMany({ where: and(isNull(clients.deletedAt), or(ilike(clients.name, like), ilike(clients.city, like), ilike(clients.email, like))), limit: 20 }) : [],
      ])
    : [[], [], []];
  const none = projRows.length + leadRows.length + clientRows.length === 0;
  return (
    <>
      <PageHeader title="Search" sub={q ? `Results for “${q}”` : "Type in the search box (Ctrl K)"} />
      {q && none && <Empty>No matches.</Empty>}
      {projRows.length > 0 && (
        <div className="card">
          <h2>Projects</h2>
          <ul className="timeline">{projRows.map((p) => <li key={p.id}><Link href={`/projects/${p.id}`}>{p.code} – {p.name}</Link> <span className="badge">{PROJECT_STATUS[p.status]?.label}</span></li>)}</ul>
        </div>
      )}
      {leadRows.length > 0 && (
        <div className="card">
          <h2>Leads</h2>
          <ul className="timeline">{leadRows.map((l) => <li key={l.id}><Link href={`/sales/leads/${l.id}`}>{l.title}</Link> <span className="badge">{STAGE_LABEL[l.stage]}</span></li>)}</ul>
        </div>
      )}
      {clientRows.length > 0 && (
        <div className="card">
          <h2>Clients</h2>
          <ul className="timeline">{clientRows.map((c) => <li key={c.id}><Link href={`/clients/${c.id}`}>{c.name}</Link> <span className="small muted">{c.city}</span></li>)}</ul>
        </div>
      )}
    </>
  );
}
