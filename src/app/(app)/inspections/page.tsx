import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Empty, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { INSPECTION_STATUS, INSPECTION_STATUSES } from "@/lib/inspections/model";
import { inspectionStatusCounts, listInspections } from "@/lib/inspections/service";
import { fmtDate } from "@/lib/util";

export default async function InspectionsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const seeAll = hasPermission(user, "inspections.view", "inspections.manage");
  const archived = sp.archived === "1" && hasPermission(user, "inspections.manage");
  const [rows, counts] = await Promise.all([listInspections(user, { status: sp.status, q: sp.q, archived }), inspectionStatusCounts(user)]);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const qs = (extra: Record<string, string>) => `/inspections?${new URLSearchParams(Object.entries({ ...sp, ...extra }).filter(([k, v]) => v && k !== "ok" && k !== "error")).toString()}`;

  return (
    <>
      <PageHeader title="Site Inspections" sub={seeAll ? "Physical and remote site inspections for every project" : "Inspections assigned to you – available offline once opened"}>
        <Button asChild><Link href="/inspections/new" style={{ textDecoration: "none" }}>New inspection</Link></Button>
      </PageHeader>
      <Flash sp={sp} />

      <div className="row" style={{ marginBottom: 12 }}>
        <Link href={qs({ status: "" })} className={`badge ${!sp.status ? "" : "mute"}`} style={{ textDecoration: "none" }}>All {total}</Link>
        {INSPECTION_STATUSES.filter((s) => counts[s.key]).map((s) => (
          <Link key={s.key} href={qs({ status: s.key })} className={`badge ${sp.status === s.key ? "" : "mute"}`} style={{ textDecoration: "none" }}>
            {s.label} {counts[s.key]}
          </Link>
        ))}
      </div>

      <form className="card row">
        <input name="q" placeholder="Search inspection, project or location" defaultValue={sp.q} style={{ maxWidth: 300 }} />
        <select name="status" defaultValue={sp.status ?? ""} style={{ maxWidth: 220 }}>
          <option value="">All statuses</option>
          {INSPECTION_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        {hasPermission(user, "inspections.manage") && <label className="check"><input type="checkbox" name="archived" value="1" defaultChecked={archived} /> Archived</label>}
        <button type="submit">Filter</button>
      </form>

      {rows.length === 0 ? (
        <div className="card"><Empty>No inspections found. Start one from a project, or with “New inspection”.</Empty></div>
      ) : (
        <>
          {/* Phones: cards */}
          <div className="grid gap-3 md:hidden">
            {rows.map((r) => (
              <Link key={r.id} href={`/inspections/${r.id}`} className="card block" style={{ textDecoration: "none", color: "inherit", marginBottom: 0 }}>
                <div className="row between">
                  <b>{r.code}</b>
                  <span className={`badge ${INSPECTION_STATUS[r.status]?.tone ?? ""}`}>{INSPECTION_STATUS[r.status]?.label ?? r.status}</span>
                </div>
                <div>{r.projectName}</div>
                <div className="small muted">{r.projectCode}{r.location ? ` · ${r.location}` : ""}</div>
                <div className="small muted">{r.inspectionType.toLowerCase()} · {r.inspectionDate || "date not set"} · {r.areas} areas · {r.cables} cable runs</div>
              </Link>
            ))}
          </div>
          <div className="card hidden overflow-x-auto md:block">
            <table>
              <thead><tr><th>Inspection</th><th>Project</th><th>Location</th><th>Type</th><th>Date</th><th className="num">Areas</th><th className="num">Cable runs</th><th>Status</th><th>Updated</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td style={{ whiteSpace: "nowrap" }}><Link href={`/inspections/${r.id}`}><b>{r.code}</b></Link></td>
                    <td>{r.projectName}<div className="small muted">{r.projectCode}</div></td>
                    <td className="small">{r.location || "—"}</td>
                    <td className="small">{r.inspectionType.toLowerCase()}</td>
                    <td className="small" style={{ whiteSpace: "nowrap" }}>{r.inspectionDate || "—"}</td>
                    <td className="num">{r.areas}</td>
                    <td className="num">{r.cables}</td>
                    <td><span className={`badge ${INSPECTION_STATUS[r.status]?.tone ?? ""}`}>{INSPECTION_STATUS[r.status]?.label ?? r.status}</span></td>
                    <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(r.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
