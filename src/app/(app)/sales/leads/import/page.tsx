import { importLeadsAction } from "@/app/actions/sales";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { CONTACT_PERMISSIONS, LEAD_SOURCES } from "@/lib/constants";
import { enforceRoute } from "@/lib/auth";

export default async function ImportLeadsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  return (
    <>
      <PageHeader title="Import leads" sub="From public business directories, authorized research sources, referral lists or your own records" />
      <Flash sp={sp} />
      <div className="notice">
        Only import data you are allowed to use: published business contact details, referral lists, or contacts who agreed to hear from MMRA. Do not import scraped or purchased personal contact lists. Duplicates are skipped automatically.
      </div>
      <form action={importLeadsAction} className="card">
        <div className="grid g3">
          <Field label="Source">
            <select name="source" defaultValue="DIRECTORY">
              {LEAD_SOURCES.filter((s) => ["DIRECTORY", "AUTHORIZED_RESEARCH", "REFERRAL", "MANUAL"].includes(s.key)).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </Field>
          <Field label="Source detail (directory name / URL / referrer)"><input name="sourceDetail" required /></Field>
          <Field label="Contact permission basis">
            <select name="contactPermission" defaultValue="BUSINESS_CONTACT">
              {CONTACT_PERMISSIONS.filter((p) => p.key !== "INBOUND").map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Permission evidence"><input name="permissionEvidence" placeholder="e.g. Business emails published on the Chamber of Commerce directory, accessed 2 Dec 2026" /></Field>
        <Field label="CSV rows" hint="Columns: name,company,email,phone,position,industry,city,website,notes (header row optional)">
          <textarea name="csv" rows={12} required />
        </Field>
        <label className="check"><input type="checkbox" name="attest" /> I confirm this data comes from a permitted source and may be used as described.</label>
        <div style={{ marginTop: 10 }}><SubmitButton>Import</SubmitButton></div>
      </form>
    </>
  );
}
