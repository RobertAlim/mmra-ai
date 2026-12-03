import Link from "next/link";
import { saveModelPriceAction } from "@/app/actions/workforce";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader, Stat } from "@/components/ui";
import { db } from "@/db";
import { aiSpendBy, monthToDateAiSpend } from "@/lib/ai/provider";
import { getSetting } from "@/lib/settings";
import { aiCostPerEntity } from "@/lib/sales/analytics";
import { enforceRoute } from "@/lib/auth";

export default async function CostsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const ai = await getSetting("ai");
  const [mtd, byModel, prices, per] = await Promise.all([monthToDateAiSpend(), aiSpendBy("model"), db.query.modelPrices.findMany(), aiCostPerEntity()]);
  const usedModels = new Set([...byModel.map((m) => String(m.key)), ...Object.values(ai.models).flatMap((t) => Object.values(t))]);
  const c = (n: number) => `${ai.costCurrency} ${Number(n).toFixed(4)}`;
  return (
    <>
      <PageHeader title="AI costs" sub="Centralized AI provider usage – per agent, purpose, model, lead, campaign and deal" />
      <Flash sp={sp} />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Month to date" value={c(mtd)} hint={ai.monthlyBudget ? `Budget ${ai.costCurrency} ${ai.monthlyBudget}` : "No budget guard set"} />
        <Stat label="Calls (all time)" value={per.perPurpose.reduce((a, b) => a + b.calls, 0)} />
        <Stat label="Models priced" value={prices.length} hint="Unpriced models record tokens only" />
        <Stat label="Provider" value={process.env.AI_PROVIDER || ai.provider} />
      </div>
      <div className="grid g2">
        <div className="card">
          <h2>By purpose & tier</h2>
          {per.perPurpose.length === 0 ? <Empty>No AI calls yet.</Empty> : (
            <table><thead><tr><th>Purpose</th><th>Tier</th><th className="num">Calls</th><th className="num">Tokens</th><th className="num">Cost</th></tr></thead>
              <tbody>{per.perPurpose.map((r, i) => <tr key={i}><td>{r.purpose}</td><td>{r.tier}</td><td className="num">{r.calls}</td><td className="num">{Number(r.tokens).toLocaleString()}</td><td className="num">{c(r.cost)}</td></tr>)}</tbody></table>
          )}
        </div>
        <div className="card">
          <h2>By agent</h2>
          <table><tbody>{per.perAgent.map((r, i) => <tr key={i}><td>{r.agentKey ?? "—"}</td><td className="num">{r.calls}</td><td className="num">{c(r.cost)}</td></tr>)}</tbody></table>
        </div>
        <div className="card">
          <h2>By lead (top 50)</h2>
          <table><tbody>{per.perLead.map((r) => <tr key={r.leadId}><td><Link href={`/sales/leads/${r.leadId}`}>{r.title}</Link></td><td className="num">{r.calls}</td><td className="num">{c(r.cost)}</td></tr>)}</tbody></table>
        </div>
        <div className="card">
          <h2>By campaign</h2>
          <table><tbody>{per.perCampaign.map((r) => <tr key={r.campaignId}><td><Link href={`/sales/campaigns/${r.campaignId}`}>{r.name}</Link></td><td className="num">{r.calls}</td><td className="num">{c(r.cost)}</td></tr>)}</tbody></table>
        </div>
      </div>
      <div className="card">
        <h2>Model prices</h2>
        <p className="small muted">Enter your provider&apos;s current prices per 1 million tokens (in {ai.costCurrency}). Costs are calculated from these figures only.</p>
        <table>
          <thead><tr><th>Model</th><th>Input / 1M tokens</th><th>Output / 1M tokens</th><th></th></tr></thead>
          <tbody>
            {[...usedModels].map((m) => {
              const p = prices.find((x) => x.model === m);
              return (
                <tr key={m}>
                  <td colSpan={4}>
                    <form action={saveModelPriceAction} className="row">
                      <input type="hidden" name="model" value={m} />
                      <span style={{ width: 220 }}>{m}</span>
                      <input name="inputPerMTok" type="number" step="0.0001" defaultValue={p?.inputPerMTok} style={{ width: 140 }} />
                      <input name="outputPerMTok" type="number" step="0.0001" defaultValue={p?.outputPerMTok} style={{ width: 140 }} />
                      <SubmitButton className="small">Save</SubmitButton>
                      {!p && <span className="badge warn">unpriced</span>}
                    </form>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
