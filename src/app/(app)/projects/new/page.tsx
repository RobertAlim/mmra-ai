import { asc, eq, isNull } from "drizzle-orm";
import { createProjectAction } from "@/app/actions/projects";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { clients, leads } from "@/db/schema";
import { enforceRoute, requirePermission } from "@/lib/auth";
import { ESTABLISHMENT_TYPES } from "@/lib/projects";
import { usersWithRole } from "@/lib/users";

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  await requirePermission("projects.manage");
  const sp = await searchParams;
  const lead = sp.lead ? await db.query.leads.findFirst({ where: eq(leads.id, sp.lead), with: { company: true } }) : null;
  const presetClient = sp.client ? await db.query.clients.findFirst({ where: eq(clients.id, sp.client) }) : null;
  const [clientList, techs, sales] = await Promise.all([
    db.query.clients.findMany({ where: isNull(clients.deletedAt), orderBy: asc(clients.name), limit: 500 }),
    usersWithRole("TECHNICIAN"),
    usersWithRole("SALES"),
  ]);
  return (
    <>
      <PageHeader title="New project" sub="Workflow Step 2 – create the project record before site inspection" />
      <Flash sp={sp} />
      <form action={createProjectAction} className="card">
        {lead && <input type="hidden" name="leadId" value={lead.id} />}
        {lead && <p className="notice">Creating the project for lead <b>{lead.title}</b>. Client, contact and gathered requirements carry over.</p>}
        <div className="grid g2">
          <Field label="Project name"><input name="name" required defaultValue={lead ? `${lead.company?.name ?? lead.title} – CCTV Installation` : presetClient ? `${presetClient.name} – CCTV Installation` : ""} /></Field>
          <Field label="Establishment type">
            <select name="establishmentType" defaultValue={presetClient?.establishmentType ?? ""}>
              <option value="">Select…</option>
              {ESTABLISHMENT_TYPES.map((t) => <option key={t}>{t}</option>)}
            </select>
          </Field>
          {!lead && (
            <>
              <Field label="Existing client">
                <select name="clientId" defaultValue={sp.client ?? ""}>
                  <option value="">— New client (enter below) —</option>
                  {clientList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="…or new client name"><input name="clientName" /></Field>
            </>
          )}
          <Field label="Project location"><input name="location" placeholder="e.g. Pasay City" defaultValue={presetClient?.city ?? ""} /></Field>
          <Field label="Assigned technician">
            <select name="assignedTechnicianId" defaultValue="">
              <option value="">Unassigned</option>
              {techs.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </Field>
          <Field label="Sales owner">
            <select name="assignedSalesId" defaultValue="">
              <option value="">Unassigned</option>
              {sales.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Description / known requirements"><textarea name="description" rows={4} defaultValue={lead?.requirementsSummary ?? ""} /></Field>
        <SubmitButton>Create project</SubmitButton>
      </form>
    </>
  );
}
