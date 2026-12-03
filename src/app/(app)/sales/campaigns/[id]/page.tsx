import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { generateContentAction, saveContentAction, submitLaunchAction, updateCampaignMetaAction } from "@/app/actions/campaigns";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader, Stat, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { campaigns } from "@/db/schema";
import { campaignAudience, campaignLink, campaignPerformance, type CampaignContentT } from "@/lib/sales/campaigns";
import { money, parseJson } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function CampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const c = await db.query.campaigns.findFirst({ where: eq(campaigns.id, id) });
  if (!c) notFound();
  const content = parseJson<CampaignContentT | null>(c.content, null);
  const perf = (await campaignPerformance()).find((p) => p.campaign.id === id)!;
  const audience = ["EMAIL", "SMS"].includes(c.channel) ? (await campaignAudience(c.channel)).length : null;
  const editable = c.status === "DRAFT";
  const hidden = <input type="hidden" name="campaignId" value={c.id} />;

  return (
    <>
      <PageHeader title={c.name} sub={`${c.channel} · code ${c.code} · ${c.objective}`}>
        <StatusBadge status={c.status} />
      </PageHeader>
      <Flash sp={sp} />
      <div className="grid g6" style={{ marginBottom: 16 }}>
        <Stat label="Messages sent" value={perf.messagesSent} />
        <Stat label="Leads attributed" value={perf.leads} />
        <Stat label="Qualified" value={perf.qualified} />
        <Stat label="Proposals" value={perf.proposals} />
        <Stat label="Won" value={perf.won} hint={money(perf.wonValue)} />
        <Stat label="Cost per lead" value={perf.costPerLead ? money(perf.costPerLead) : "—"} hint={`AI cost ${perf.aiCost.toFixed(4)}`} />
      </div>
      <p className="small muted">Attribution link (use in posts, ads, flyers QR codes): <b>{campaignLink(c.code)}</b>{audience !== null && ` · Eligible ${c.channel} recipients (opted-in/inbound only): ${audience}`}</p>

      <div className="grid g2">
        <div className="card">
          <h2>Content</h2>
          <form action={saveContentAction}>
            {hidden}
            <Field label="Headline"><input name="headline" defaultValue={content?.headline} disabled={!editable} /></Field>
            <Field label="Facebook post"><textarea name="facebookPost" rows={5} defaultValue={content?.facebookPost} disabled={!editable} /></Field>
            <Field label="Email subject"><input name="emailSubject" defaultValue={content?.emailSubject} disabled={!editable} /></Field>
            <Field label="Email body" hint="An unsubscribe footer is appended automatically"><textarea name="emailBody" rows={7} defaultValue={content?.emailBody} disabled={!editable} /></Field>
            <Field label="SMS text" hint="'Reply STOP to opt out' is appended automatically"><textarea name="smsText" rows={2} defaultValue={content?.smsText} disabled={!editable} /></Field>
            <Field label="Website blurb"><textarea name="websiteBlurb" rows={3} defaultValue={content?.websiteBlurb} disabled={!editable} /></Field>
            <Field label="Call to action"><input name="callToAction" defaultValue={content?.callToAction} disabled={!editable} /></Field>
            <Field label="Notes"><input name="notes" defaultValue={content?.notes} disabled={!editable} /></Field>
            {editable && <SubmitButton className="secondary">Save content</SubmitButton>}
          </form>
        </div>
        <div>
          {editable && (
            <div className="card">
              <h2>Generate with the Digital Marketing Agent</h2>
              <form action={generateContentAction}>
                {hidden}
                <Field label="Brief"><textarea name="brief" rows={4} placeholder="Offer, key message, tone, things to avoid…" /></Field>
                <SubmitButton>Generate draft</SubmitButton>
              </form>
            </div>
          )}
          {editable && content && (
            <div className="card">
              <h2>Launch</h2>
              <p className="small">Launching requires approval. Email/SMS go only to opted-in or inbound contacts who have not opted out; Facebook posts publish to your Page.</p>
              <form action={submitLaunchAction}>{hidden}<SubmitButton>Submit for launch approval</SubmitButton></form>
            </div>
          )}
          <div className="card">
            <h2>Budget & status</h2>
            <form action={updateCampaignMetaAction}>
              {hidden}
              <div className="grid g2">
                <Field label="Budget"><input name="budget" type="number" step="0.01" defaultValue={c.budget ?? ""} /></Field>
                <Field label="Actual spend (from your ad account)"><input name="spend" type="number" step="0.01" defaultValue={c.spend ?? ""} /></Field>
              </div>
              <Field label="Close campaign">
                <select name="status" defaultValue=""><option value="">Keep status ({c.status.toLowerCase()})</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option></select>
              </Field>
              <SubmitButton className="secondary">Save</SubmitButton>
            </form>
            {c.externalPostId && <p className="small muted">Facebook post id: {c.externalPostId}</p>}
          </div>
        </div>
      </div>
    </>
  );
}
