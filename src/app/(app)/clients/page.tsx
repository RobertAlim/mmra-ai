import { Building2, Plus } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { cities, listClients } from "@/lib/clients";
import { ESTABLISHMENT_TYPES } from "@/lib/projects";

export default async function ClientsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const archived = sp.archived === "1";
  const [rows, cityList] = await Promise.all([listClients({ q: sp.q, establishmentType: sp.type, city: sp.city, archived }), cities()]);
  return (
    <>
      <PageHeader title="Clients" sub={archived ? "Archived clients" : "Organizations MMRA serves or is quoting"}>
        {hasPermission(user, "clients.manage") && (
          <Button asChild><Link href="/clients/new" style={{ textDecoration: "none" }}><Plus /> New client</Link></Button>
        )}
      </PageHeader>
      <Flash sp={sp} />
      <form className="card row">
        <input name="q" placeholder="Search name, city, email or phone" defaultValue={sp.q} style={{ maxWidth: 300 }} />
        <select name="type" defaultValue={sp.type ?? ""} style={{ maxWidth: 200 }}>
          <option value="">All establishment types</option>
          {ESTABLISHMENT_TYPES.map((t) => <option key={t}>{t}</option>)}
        </select>
        <select name="city" defaultValue={sp.city ?? ""} style={{ maxWidth: 180 }}>
          <option value="">All cities</option>
          {cityList.map((c) => <option key={c}>{c}</option>)}
        </select>
        <label className="check"><input type="checkbox" name="archived" value="1" defaultChecked={archived} /> Archived</label>
        <button type="submit">Filter</button>
      </form>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <Empty>{archived ? "No archived clients." : "No clients yet. They're created from leads, from new projects, or here."}</Empty>
        ) : (
          <table>
            <thead><tr><th>Client</th><th>Type</th><th>City</th><th>Primary contact</th><th className="num">Projects</th><th className="num">Open</th><th className="num">Leads</th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link href={`/clients/${c.id}`} className="flex items-center gap-2 font-semibold"><Building2 className="size-4 text-lime-700" />{c.name}</Link>
                    {c.email && <div className="small muted">{c.email}</div>}
                  </td>
                  <td>{c.establishmentType ? <Badge variant="gray">{c.establishmentType}</Badge> : "—"}</td>
                  <td className="small">{c.city || "—"}</td>
                  <td className="small">{c.primaryContact ? <>{c.primaryContact.fullName}<div className="muted">{c.primaryContact.phone || c.primaryContact.email}</div></> : "—"}</td>
                  <td className="num">{c.projects}</td>
                  <td className="num">{c.openProjects}</td>
                  <td className="num">{c.leads}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
