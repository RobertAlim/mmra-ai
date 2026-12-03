import { createClientAction } from "@/app/actions/clients";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, requirePermission } from "@/lib/auth";
import { ESTABLISHMENT_TYPES } from "@/lib/projects";

export default async function NewClientPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  await requirePermission("clients.manage");
  const sp = await searchParams;
  return (
    <>
      <PageHeader title="New client" />
      <Flash sp={sp} />
      <form action={createClientAction}>
        <div className="grid g2">
          <div className="card">
            <h2>Organization</h2>
            <div className="grid g2">
              <Field label="Client name *"><input name="name" required maxLength={200} /></Field>
              <Field label="Establishment type">
                <select name="establishmentType" defaultValue=""><option value="">Select…</option>{ESTABLISHMENT_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
              </Field>
              <Field label="Phone"><input name="phone" /></Field>
              <Field label="Email"><input name="email" type="email" /></Field>
              <Field label="City"><input name="city" /></Field>
              <Field label="TIN"><input name="tin" /></Field>
              <Field label="Website"><input name="website" /></Field>
              <Field label="Industry"><input name="industry" /></Field>
            </div>
            <Field label="Address"><input name="address" /></Field>
            <Field label="Notes"><textarea name="notes" rows={3} /></Field>
          </div>
          <div className="card">
            <h2>Primary contact (optional)</h2>
            <Field label="Full name"><input name="contact_fullName" /></Field>
            <Field label="Position"><input name="contact_position" /></Field>
            <div className="grid g2">
              <Field label="Mobile"><input name="contact_phone" /></Field>
              <Field label="Email"><input name="contact_email" type="email" /></Field>
            </div>
            <SubmitButton>Create client</SubmitButton>
          </div>
        </div>
      </form>
    </>
  );
}
