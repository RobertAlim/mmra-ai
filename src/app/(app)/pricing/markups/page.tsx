import { setMarkupAction } from "@/app/actions/pricing";
import { SubmitButton } from "@/components/SubmitButton";
import { Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { PRODUCT_CATEGORIES } from "@/lib/constants";
import { markupHistory } from "@/lib/pricing/service";
import { fmtDate } from "@/lib/util";

export default async function MarkupsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const owner = hasPermission(user, "pricing.manage");
  const [rules, hist] = await Promise.all([db.query.pricingRules.findMany(), markupHistory()]);

  return (
    <>
      <PageHeader title="Markup rules" sub="Selling price = item price in use × (1 + category markup). Installation markup applies to installation costs (Settings → Pricing)." />
      <Flash sp={sp} />
      <div className="grid g2">
        <div className="card">
          <h2>Markup per category {!owner && <span className="badge mute">owner only</span>}</h2>
          <table>
            <tbody>
              {[...PRODUCT_CATEGORIES, "INSTALLATION"].map((cat) => {
                const r = rules.find((x) => x.category === cat);
                return (
                  <tr key={cat}>
                    <td>
                      <form action={setMarkupAction} className="row">
                        <input type="hidden" name="category" value={cat} />
                        <span style={{ width: 130 }}>{cat.toLowerCase()}</span>
                        <input name="markupPct" type="number" step="0.01" min={0} max={500} defaultValue={r?.markupPct} placeholder="markup %" style={{ width: 120 }} disabled={!owner} />
                        <span className="small muted">%</span>
                        {owner && <SubmitButton className="secondary small">Save</SubmitButton>}
                        {!r && <span className="badge warn">not set</span>}
                      </form>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h2>Markup history</h2>
          {hist.length === 0 ? <p className="muted small">No changes recorded since Phase 5.</p> : (
            <table>
              <thead><tr><th>When</th><th>Category</th><th className="num">From</th><th className="num">To</th><th>By</th></tr></thead>
              <tbody>{hist.map((h) => <tr key={h.id}><td className="small">{fmtDate(h.createdAt)}</td><td>{(h.category ?? "").toLowerCase()}</td><td className="num">{h.oldValue ?? "—"}%</td><td className="num">{h.newValue}%</td><td className="small">{h.userLabel}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      </div>
    </>
  );
}
