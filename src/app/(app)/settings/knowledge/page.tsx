import { asc } from "drizzle-orm";
import { deleteKnowledgeAction, saveKnowledgeAction } from "@/app/actions/settings";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { knowledgeEntries } from "@/db/schema";
import { enforceRoute } from "@/lib/auth";

export default async function KnowledgePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const user = await enforceRoute();
  const rows = await db.query.knowledgeEntries.findMany({ orderBy: asc(knowledgeEntries.createdAt) });
  const isOwner = user.role === "OWNER";
  return (
    <>
      <PageHeader title="Company knowledge" sub="Approved company information is the ONLY company information AI agents may share with customers" />
      <Flash sp={sp} />
      {rows.map((e) => (
        <form key={e.id} action={saveKnowledgeAction} className="card">
          <input type="hidden" name="entryId" value={e.id} />
          <div className="row between">
            <input name="title" defaultValue={e.title} style={{ maxWidth: 420, fontWeight: 600 }} />
            {e.approved ? <span className="badge ok">approved</span> : <span className="badge warn">not approved – agents ignore it</span>}
          </div>
          <textarea name="content" rows={4} defaultValue={e.content} style={{ marginTop: 8 }} />
          <div className="row" style={{ marginTop: 8 }}>
            {isOwner && <label className="check"><input type="checkbox" name="approved" defaultChecked={e.approved} /> Approved for customer communication</label>}
            <SubmitButton className="secondary small">Save</SubmitButton>
          </div>
        </form>
      ))}
      {isOwner && rows.length > 0 && (
        <details className="card">
          <summary>Delete an entry</summary>
          <form action={deleteKnowledgeAction} className="row" style={{ marginTop: 8 }}>
            <select name="entryId" style={{ width: 320 }}>{rows.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}</select>
            <SubmitButton className="danger small" confirm="Delete this entry?">Delete</SubmitButton>
          </form>
        </details>
      )}
      <form action={saveKnowledgeAction} className="card">
        <h2>Add entry</h2>
        <Field label="Title"><input name="title" /></Field>
        <Field label="Content"><textarea name="content" rows={4} /></Field>
        {isOwner && <label className="check"><input type="checkbox" name="approved" /> Approved</label>}
        <SubmitButton>Add</SubmitButton>
      </form>
    </>
  );
}
