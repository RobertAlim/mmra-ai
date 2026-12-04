import Link from "next/link";
import { Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { listTemplates } from "@/lib/proposals/service";
import { fmtDate } from "@/lib/util";

export default async function TemplatesPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const rows = await listTemplates();
  return (
    <>
      <PageHeader title="Proposal templates" sub="Structure and wording of client proposals">
        {hasPermission(user, "proposals.manage") && <Link className="btn" href="/proposals/templates/new">New template</Link>}
      </PageHeader>
      <Flash sp={sp} />
      <div className="card">
        <table>
          <thead><tr><th>Template</th><th>Sections</th><th>Status</th><th>Updated</th></tr></thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id}>
                <td><Link href={`/proposals/templates/${t.id}`}><b>{t.name}</b></Link><div className="small muted">{t.description}</div></td>
                <td className="small">{(JSON.parse(t.sections) as { title: string }[]).map((s) => s.title).join(" · ")}</td>
                <td>{t.isDefault ? <span className="badge ok">default</span> : t.active ? <span className="badge">active</span> : <span className="badge mute">inactive</span>}</td>
                <td className="small muted">{fmtDate(t.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
