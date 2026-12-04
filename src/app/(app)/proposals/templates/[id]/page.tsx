import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TemplateEditor } from "@/components/proposals/TemplateEditor";
import { Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { proposalTemplates } from "@/db/schema";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { DEFAULT_TEMPLATE, PLACEHOLDERS, type TemplateSection } from "@/lib/proposals/template";

export default async function TemplatePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const isNew = id === "new";
  const t = isNew ? null : /^[0-9a-f-]{36}$/i.test(id) ? await db.query.proposalTemplates.findFirst({ where: eq(proposalTemplates.id, id) }) : null;
  if (!isNew && !t) notFound();
  const canEdit = hasPermission(user, "proposals.manage");
  return (
    <>
      <PageHeader title={isNew ? "New proposal template" : t!.name} sub="Changes apply to proposals prepared after saving; existing proposals keep their text.">
        <Link className="btn secondary" href="/proposals/templates">All templates</Link>
      </PageHeader>
      <Flash sp={sp} />
      {canEdit ? (
        <TemplateEditor
          id={t?.id ?? null}
          name={t?.name ?? ""}
          description={t?.description ?? ""}
          isDefault={t?.isDefault ?? false}
          active={t?.active ?? true}
          initial={t ? (JSON.parse(t.sections) as TemplateSection[]) : DEFAULT_TEMPLATE.sections}
          placeholders={PLACEHOLDERS}
        />
      ) : (
        <div className="card">Read only.</div>
      )}
    </>
  );
}
