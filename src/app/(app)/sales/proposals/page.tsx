import { desc } from "drizzle-orm";
import Link from "next/link";
import { Empty, Flash, PageHeader, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { proposals } from "@/db/schema";
import { pricingReadiness } from "@/lib/cctv/pricing";
import { fmtDate, money } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function ProposalsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const [rows, ready] = await Promise.all([db.query.proposals.findMany({ orderBy: desc(proposals.createdAt), with: { lead: { with: { company: true } } }, limit: 300 }), pricingReadiness()]);
  return (
    <>
      <PageHeader title="Proposals & Quotations" sub="Prepared by the Proposal Agent with the Technical Agent, priced from approved supplier prices and company rules" />
      <Flash sp={sp} />
      <div className="notice">Legacy lead-based quotes are retired (read only). New quotations and client proposals are created from validated projects under <a href="/quotations">Quotations</a> and <a href="/proposals">Proposals</a>.</div>
      {!ready.ok && <div className="notice">Pricing not ready: {ready.missing.join("; ")}. <Link href="/pricing/items">Configure →</Link></div>}
      <div className="card">
        {rows.length === 0 ? <Empty>No proposals yet. Generate one from a lead whose CCTV requirements are complete.</Empty> : (
          <table>
            <thead><tr><th>Number</th><th>Customer</th><th>Status</th><th className="num">Cameras</th><th className="num">Cost</th><th className="num">Selling (ex VAT)</th><th className="num">Total</th><th className="num">GP</th><th className="num">Margin</th><th>Created</th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`/sales/proposals/${p.id}`}><b>{p.number}</b></Link> v{p.version}</td>
                  <td><Link href={`/sales/leads/${p.leadId}`}>{p.lead.company?.name ?? p.lead.title}</Link></td>
                  <td><StatusBadge status={p.status} /></td>
                  <td className="num">{p.cameraCount}</td>
                  <td className="num">{money(p.equipmentCost + p.installationCost)}</td>
                  <td className="num">{money(p.subtotal)}</td>
                  <td className="num">{money(p.total)}</td>
                  <td className="num">{money(p.grossProfit)}</td>
                  <td className="num">{p.marginPct}%</td>
                  <td className="small">{fmtDate(p.createdAt, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
