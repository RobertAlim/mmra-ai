import { and, desc, eq, ilike, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import Link from "next/link";
import { Empty, Flash, PageHeader, StageBadge, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { clients, clientContacts, leads } from "@/db/schema";
import { LEAD_SOURCES, SOURCE_LABEL, STAGES } from "@/lib/constants";
import { fmtDate, money } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function LeadsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const conds: SQL[] = [sp.archived === "1" ? isNotNull(leads.deletedAt) : isNull(leads.deletedAt)];
  if (sp.stage) conds.push(eq(leads.stage, sp.stage));
  if (sp.source) conds.push(eq(leads.source, sp.source));
  if (sp.priority) conds.push(eq(leads.priority, sp.priority));
  if (sp.q) {
    const q = `%${sp.q}%`;
    conds.push(or(ilike(leads.title, q), ilike(clients.name, q), ilike(clientContacts.fullName, q), ilike(clientContacts.email, q), ilike(clientContacts.phone, q))!);
  }
  const rows = await db
    .select({ lead: leads, company: clients, contact: clientContacts })
    .from(leads)
    .leftJoin(clients, eq(leads.clientId, clients.id))
    .leftJoin(clientContacts, eq(leads.contactId, clientContacts.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(leads.score), desc(leads.createdAt))
    .limit(500);

  return (
    <>
      <PageHeader title="Lead Management" sub="Centralized CRM – customers, clients, contacts and lead scoring">
        <Link className="btn" href="/sales/leads/new">New lead</Link>
        <Link className="btn secondary" href="/sales/leads/import">Import</Link>
      </PageHeader>
      <Flash sp={sp} />
      <form className="card row">
        <input name="q" placeholder="Search name, company, email, phone" defaultValue={sp.q} style={{ width: 280 }} />
        <select name="stage" defaultValue={sp.stage ?? ""} style={{ width: 200 }}>
          <option value="">All stages</option>
          {STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <select name="source" defaultValue={sp.source ?? ""} style={{ width: 220 }}>
          <option value="">All sources</option>
          {LEAD_SOURCES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <select name="priority" defaultValue={sp.priority ?? ""} style={{ width: 130 }}>
          <option value="">Any priority</option>
          <option>HIGH</option><option>MEDIUM</option><option>LOW</option>
        </select>
        <label className="check"><input type="checkbox" name="archived" value="1" defaultChecked={sp.archived === "1"} /> Archived</label>
        <button type="submit">Filter</button>
      </form>
      <div className="card">
        {rows.length === 0 ? (
          <Empty>No leads match. Leads arrive from website inquiries, chat, Facebook, SMS, referrals, permitted imports and manual registration.</Empty>
        ) : (
          <table>
            <thead>
              <tr><th>Lead</th><th>Contact</th><th>Source</th><th>Stage</th><th className="num">Score</th><th>Priority</th><th className="num">Est. value</th><th>Assigned</th><th>Next follow-up</th></tr>
            </thead>
            <tbody>
              {rows.map(({ lead, company, contact }) => (
                <tr key={lead.id}>
                  <td>
                    <Link href={`/sales/leads/${lead.id}`}><b>{lead.title}</b></Link>
                    <div className="small muted">{company?.name}{lead.doNotContact && <span className="badge bad" style={{ marginLeft: 6 }}>do not contact</span>}</div>
                  </td>
                  <td className="small">{contact?.fullName}<div className="muted">{contact?.email || contact?.phone}</div></td>
                  <td className="small">{SOURCE_LABEL[lead.source] ?? lead.source}</td>
                  <td><StageBadge stage={lead.stage} /></td>
                  <td className="num">{lead.score}</td>
                  <td><StatusBadge status={lead.priority} /></td>
                  <td className="num">{money(lead.estimatedValue)}</td>
                  <td className="small">{lead.assignedAgentKey?.replace("sales.", "") ?? "—"}</td>
                  <td className="small">{fmtDate(lead.nextFollowUpAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
