import { createLeadAction } from "@/app/actions/sales";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { CONTACT_PERMISSIONS, LEAD_SOURCES } from "@/lib/constants";
import { enforceRoute } from "@/lib/auth";

export default async function NewLeadPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  return (
    <>
      <PageHeader title="Register a lead" sub="Manually register a real prospect. Record where the lead came from and the basis for contacting them." />
      <Flash sp={sp} />
      <form action={createLeadAction}>
        <div className="grid g2">
          <div className="card">
            <h2>Company & contact</h2>
            <div className="grid g2">
              <Field label="Company name"><input name="companyName" /></Field>
              <Field label="Industry"><input name="industry" placeholder="e.g. Retail, Warehouse, School" /></Field>
              <Field label="Website"><input name="website" placeholder="https://" /></Field>
              <Field label="City"><input name="city" /></Field>
              <Field label="Address"><input name="address" /></Field>
              <Field label="Lead title (optional)"><input name="title" placeholder="Auto: Company – CCTV" /></Field>
              <Field label="Contact person"><input name="contactName" /></Field>
              <Field label="Position"><input name="position" /></Field>
              <Field label="Email"><input name="email" type="email" /></Field>
              <Field label="Phone"><input name="phone" placeholder="09XX XXX XXXX" /></Field>
            </div>
          </div>
          <div className="card">
            <h2>Source & permission</h2>
            <Field label="Lead source">
              <select name="source" required defaultValue="MANUAL">
                {LEAD_SOURCES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </Field>
            <Field label="Source detail" hint="e.g. referrer's name, directory name & URL, event"><input name="sourceDetail" /></Field>
            <Field label="Contact permission basis" hint="Controls which channels the AI may use. 'Published business contact' = email only, with opt-out.">
              <select name="contactPermission" required defaultValue="NONE">
                {CONTACT_PERMISSIONS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
            </Field>
            <Field label="Permission evidence" hint="Required unless Inbound/None – how and when permission was obtained"><textarea name="permissionEvidence" rows={3} /></Field>
            <h2 style={{ marginTop: 14 }}>Initial needs</h2>
            <Field label="Potential CCTV requirements"><textarea name="requirementsNote" rows={3} placeholder="What the prospect said they need" /></Field>
            <Field label="Estimated project value (optional, from the customer)"><input name="estimatedValue" type="number" step="0.01" /></Field>
            <SubmitButton>Create lead</SubmitButton>
          </div>
        </div>
      </form>
    </>
  );
}
