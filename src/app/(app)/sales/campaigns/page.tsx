import Link from "next/link";
import { createCampaignAction } from "@/app/actions/campaigns";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Field, Flash, PageHeader, StatusBadge } from "@/components/ui";
import { campaignPerformance } from "@/lib/sales/campaigns";
import { fmtDate, money } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const perf = await campaignPerformance();
  return (
    <>
      <PageHeader title="Campaigns" sub="Digital Marketing Agent – content drafts, approved launches, real attribution" />
      <Flash sp={sp} />
      <div className="card">
        {perf.length === 0 ? (
          <Empty>No campaigns yet.</Empty>
        ) : (
          <table>
            <thead><tr><th>Campaign</th><th>Channel</th><th>Status</th><th className="num">Sent</th><th className="num">Leads</th><th className="num">Qualified</th><th className="num">Proposals</th><th className="num">Won</th><th className="num">Won value</th><th className="num">Spend</th><th>Start</th></tr></thead>
            <tbody>
              {perf.map((p) => (
                <tr key={p.campaign.id}>
                  <td><Link href={`/sales/campaigns/${p.campaign.id}`}><b>{p.campaign.name}</b></Link><div className="small muted">code {p.campaign.code}</div></td>
                  <td>{p.campaign.channel}</td>
                  <td><StatusBadge status={p.campaign.status} /></td>
                  <td className="num">{p.messagesSent}</td>
                  <td className="num">{p.leads}</td>
                  <td className="num">{p.qualified}</td>
                  <td className="num">{p.proposals}</td>
                  <td className="num">{p.won}</td>
                  <td className="num">{money(p.wonValue)}</td>
                  <td className="num">{money(p.campaign.spend)}</td>
                  <td className="small">{fmtDate(p.campaign.startAt, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h2>New campaign</h2>
        <form action={createCampaignAction} className="grid g3">
          <Field label="Name"><input name="name" required /></Field>
          <Field label="Channel">
            <select name="channel">
              <option value="FACEBOOK_POST">Facebook Page post</option>
              <option value="EMAIL">Email (opted-in contacts)</option>
              <option value="SMS">SMS (opted-in contacts)</option>
              <option value="WEBSITE">Website / landing link</option>
              <option value="OTHER">Other (offline, flyers…)</option>
            </select>
          </Field>
          <Field label="Budget (optional)"><input name="budget" type="number" step="0.01" /></Field>
          <Field label="Objective"><input name="objective" placeholder="e.g. Site surveys for warehouses in Cavite" /></Field>
          <Field label="Audience"><input name="audience" placeholder="Who it targets" /></Field>
          <div className="grid g2">
            <Field label="Start"><input name="startAt" type="date" /></Field>
            <Field label="End"><input name="endAt" type="date" /></Field>
          </div>
          <div><SubmitButton>Create</SubmitButton></div>
        </form>
      </div>
    </>
  );
}
