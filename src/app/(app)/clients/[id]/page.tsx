import { Building2, Mail, MapPin, Phone, Star } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  addClientNoteAction,
  addContactAction,
  archiveClientAction,
  contactStateAction,
  restoreClientAction,
  updateClientAction,
  updateContactAction,
} from "@/app/actions/clients";
import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Empty, Field, Flash, PageHeader, StageBadge } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { getClientFull } from "@/lib/clients";
import { ESTABLISHMENT_TYPES, PROJECT_STATUS } from "@/lib/projects";
import { fmtDate } from "@/lib/util";

export default async function ClientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const c = await getClientFull(id);
  if (!c) notFound();
  const canManage = hasPermission(user, "clients.manage") && !c.deletedAt;
  const activeContacts = c.contacts.filter((x) => !x.deletedAt);
  const archivedContacts = c.contacts.filter((x) => x.deletedAt);
  const hidden = <input type="hidden" name="clientId" value={c.id} />;

  return (
    <>
      <PageHeader title={c.name} sub={[c.establishmentType, c.city].filter(Boolean).join(" · ") || "Client"}>
        {c.deletedAt && <Badge variant="gray">Archived {fmtDate(c.deletedAt, false)}</Badge>}
        {hasPermission(user, "projects.manage") && !c.deletedAt && <Link className="btn" href={`/projects/new?client=${c.id}`}>New project</Link>}
      </PageHeader>
      <Flash sp={sp} />

      <div className="grid g3" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="label">Projects</div><div className="value">{c.projects.length}</div><div className="hint">{c.projects.filter((p) => !["COMPLETED", "CANCELLED"].includes(p.status)).length} open</div></div>
        <div className="stat"><div className="label">Leads</div><div className="value">{c.leads.length}</div></div>
        <div className="stat"><div className="label">Contacts</div><div className="value">{activeContacts.length}</div></div>
      </div>

      <div className="grid g2">
        <div>
          <div className="card">
            <h2>Projects</h2>
            {c.projects.length === 0 ? <Empty>No projects yet.</Empty> : (
              <table>
                <tbody>
                  {c.projects.map((p) => (
                    <tr key={p.id}>
                      <td><Link href={`/projects/${p.id}`}><b>{p.code}</b></Link><div className="small muted">{p.name}</div></td>
                      <td><Badge variant={p.status === "IN_PROGRESS" ? "blue" : "default"}>{PROJECT_STATUS[p.status]?.label ?? p.status}</Badge></td>
                      <td style={{ minWidth: 110 }}><Progress value={PROJECT_STATUS[p.status]?.progress ?? 0} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {hasPermission(user, "leads.view") && (
            <div className="card">
              <h2>Leads</h2>
              {c.leads.length === 0 ? <Empty>No leads.</Empty> : (
                <table>
                  <tbody>
                    {c.leads.map((l) => (
                      <tr key={l.id}><td><Link href={`/sales/leads/${l.id}`}>{l.title}</Link></td><td><StageBadge stage={l.stage} /></td><td className="small muted">{fmtDate(l.createdAt, false)}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          <div className="card">
            <h2>Contacts</h2>
            {activeContacts.length === 0 && <Empty>No contacts yet.</Empty>}
            {activeContacts.map((ct) => (
              <details key={ct.id} className="rounded-xl border border-neutral-200 p-3" style={{ marginBottom: 8 }}>
                <summary className="flex items-center gap-2">
                  {ct.isPrimary && <Star className="size-4 fill-lime-400 text-lime-600" aria-label="Primary contact" />}
                  <span>{ct.fullName}</span>
                  <span className="small muted font-normal">{[ct.position, ct.phone, ct.email].filter(Boolean).join(" · ")}</span>
                </summary>
                {canManage && (
                  <>
                    <form action={updateContactAction} style={{ marginTop: 10 }}>
                      {hidden}
                      <input type="hidden" name="contactId" value={ct.id} />
                      <div className="grid g2">
                        <Field label="Full name"><input name="fullName" defaultValue={ct.fullName} required /></Field>
                        <Field label="Position"><input name="position" defaultValue={ct.position} /></Field>
                        <Field label="Mobile"><input name="phone" defaultValue={ct.phone} /></Field>
                        <Field label="Email"><input name="email" type="email" defaultValue={ct.email} /></Field>
                      </div>
                      <Field label="Notes"><input name="notes" defaultValue={ct.notes} /></Field>
                      <SubmitButton className="secondary small">Save contact</SubmitButton>
                    </form>
                    <form action={contactStateAction} className="row" style={{ marginTop: 8 }}>
                      {hidden}
                      <input type="hidden" name="contactId" value={ct.id} />
                      {!ct.isPrimary && <SubmitButton className="secondary small" name="op" value="primary">Make primary</SubmitButton>}
                      <SubmitButton className="secondary small" name="op" value="archive" confirm="Archive this contact?">Archive</SubmitButton>
                    </form>
                  </>
                )}
              </details>
            ))}
            {archivedContacts.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="small">Archived contacts ({archivedContacts.length})</summary>
                {archivedContacts.map((ct) => (
                  <form key={ct.id} action={contactStateAction} className="row small" style={{ marginTop: 6 }}>
                    {hidden}
                    <input type="hidden" name="contactId" value={ct.id} />
                    <span className="muted">{ct.fullName}</span>
                    {canManage && <SubmitButton className="secondary small" name="op" value="restore">Restore</SubmitButton>}
                  </form>
                ))}
              </details>
            )}
            {canManage && (
              <details style={{ marginTop: 12 }}>
                <summary>Add contact</summary>
                <form action={addContactAction} style={{ marginTop: 8 }}>
                  {hidden}
                  <div className="grid g2">
                    <Field label="Full name *"><input name="fullName" required /></Field>
                    <Field label="Position"><input name="position" /></Field>
                    <Field label="Mobile"><input name="phone" /></Field>
                    <Field label="Email"><input name="email" type="email" /></Field>
                  </div>
                  <label className="check"><input type="checkbox" name="isPrimary" /> Primary contact</label>
                  <div style={{ marginTop: 8 }}><SubmitButton className="small">Add contact</SubmitButton></div>
                </form>
              </details>
            )}
          </div>
        </div>

        <div>
          <div className="card">
            <h2 className="flex items-center gap-2"><Building2 className="size-5 text-lime-700" /> Details</h2>
            {canManage ? (
              <form action={updateClientAction}>
                {hidden}
                <div className="grid g2">
                  <Field label="Name"><input name="name" defaultValue={c.name} required /></Field>
                  <Field label="Establishment type">
                    <select name="establishmentType" defaultValue={c.establishmentType}><option value="">—</option>{ESTABLISHMENT_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
                  </Field>
                  <Field label="Phone"><input name="phone" defaultValue={c.phone} /></Field>
                  <Field label="Email"><input name="email" type="email" defaultValue={c.email} /></Field>
                  <Field label="City"><input name="city" defaultValue={c.city} /></Field>
                  <Field label="TIN"><input name="tin" defaultValue={c.tin} /></Field>
                  <Field label="Website"><input name="website" defaultValue={c.website} /></Field>
                  <Field label="Industry"><input name="industry" defaultValue={c.industry} /></Field>
                </div>
                <Field label="Address"><input name="address" defaultValue={c.address} /></Field>
                <Field label="Notes"><textarea name="notes" rows={3} defaultValue={c.notes} /></Field>
                <SubmitButton className="secondary small">Save details</SubmitButton>
              </form>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {c.address && <li className="flex gap-2"><MapPin className="size-4 text-neutral-500" />{c.address}{c.city ? `, ${c.city}` : ""}</li>}
                {c.phone && <li className="flex gap-2"><Phone className="size-4 text-neutral-500" />{c.phone}</li>}
                {c.email && <li className="flex gap-2"><Mail className="size-4 text-neutral-500" />{c.email}</li>}
                {c.notes && <li className="pt-2 text-neutral-600">{c.notes}</li>}
              </ul>
            )}
          </div>

          <div className="card">
            <h2>History</h2>
            <form action={addClientNoteAction} className="row" style={{ marginBottom: 8 }}>
              {hidden}
              <select name="type" style={{ width: 110 }}><option>NOTE</option><option>CALL</option><option>MEETING</option><option>EMAIL</option></select>
              <input name="content" placeholder="Log a call, meeting or note" style={{ flex: 1, width: "auto" }} />
              <SubmitButton className="secondary small">Add</SubmitButton>
            </form>
            <ul className="timeline">
              {c.activity.map((a) => (
                <li key={a.id} className="small">
                  <span className="muted">{fmtDate(a.createdAt)}</span> <span className="badge mute">{a.type.toLowerCase()}</span> {a.content} <span className="muted">– {a.actorLabel}</span>
                </li>
              ))}
            </ul>
          </div>

          {hasPermission(user, "clients.manage") && (
            <div className="card">
              <h2>{c.deletedAt ? "Restore client" : "Archive client"}</h2>
              {c.deletedAt ? (
                <form action={restoreClientAction}>{hidden}<SubmitButton className="secondary">Restore client</SubmitButton></form>
              ) : (
                <form action={archiveClientAction} className="row">
                  {hidden}
                  <input name="reason" placeholder="Reason (optional)" style={{ maxWidth: 280 }} />
                  <SubmitButton className="danger small" confirm="Archive this client? It will be hidden from lists; history is kept.">Archive</SubmitButton>
                </form>
              )}
              <p className="small muted" style={{ marginTop: 6 }}>Archiving hides the client but keeps all history. Clients with authorized or in-progress projects can&apos;t be archived.</p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
