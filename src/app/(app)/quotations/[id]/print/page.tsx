/** Internal quotation print-out (the client-facing proposal document comes in Phase 7). Costs are shown only to pricing.view users. */
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { getQuotation, QUOTE_STATUS } from "@/lib/quotations/service";
import { getSetting } from "@/lib/settings";
import { fmtDate } from "@/lib/util";

export default async function QuotationPrint({ params }: { params: Promise<{ id: string }> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const d = await getQuotation(id);
  if (!d) notFound();
  const { q, lines } = d;
  const company = await getSetting("company");
  const seeCost = hasPermission(user, "pricing.view");
  const m = (v: number | null) => (v === null ? "—" : v.toLocaleString("en-PH", { minimumFractionDigits: 2 }));
  const priced = lines.filter((l) => l.status === "PRICED" || l.status === "NEEDS_CONFIRMATION");
  return (
    <div className="mx-auto max-w-[960px] space-y-4 bg-white p-2 text-[13px]">
      <div className="no-print row between"><span className="small muted">Internal copy – {QUOTE_STATUS[q.status]?.label}</span><PrintButton /></div>
      <header className="flex justify-between border-b-2 border-neutral-900 pb-3">
        <div><div className="text-lg font-bold">{company.name}</div><div className="small muted">{[company.address, company.phone, company.email, company.tin && `TIN ${company.tin}`].filter(Boolean).join(" · ")}</div></div>
        <div className="text-right"><div className="text-xl font-bold">Quotation</div><div className="font-mono">{q.number} · rev {q.revision}</div><div className="small">{q.status === "APPROVED" ? `Approved · valid until ${q.validUntil}` : QUOTE_STATUS[q.status]?.label}</div></div>
      </header>
      <div className="grid grid-cols-2 gap-x-6">
        <div><b>Client:</b> {q.project.client?.name ?? "—"}</div>
        <div><b>Project:</b> {q.project.code} – {q.project.name}</div>
        <div><b>Location:</b> {q.project.location || "—"}</div>
        <div><b>Date:</b> {fmtDate(q.approvedAt ?? q.createdAt, false)}</div>
      </div>
      <table>
        <thead><tr><th>#</th><th>Item</th><th className="num">Qty</th><th>Unit</th>{seeCost && <th className="num">Unit cost</th>}<th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {priced.map((l, i) => (
            <tr key={l.id}><td>{i + 1}</td><td><b>{l.itemName || l.description}</b><div className="small muted">{l.sku}{l.specification ? ` · ${l.specification.slice(0, 120)}` : ""}</div></td><td className="num">{l.quantity}</td><td>{l.unit}</td>{seeCost && <td className="num">{m(l.unitCost)}</td>}<td className="num">{m(l.unitPrice)}</td><td className="num">{m(l.linePrice)}</td></tr>
          ))}
          <tr><td colSpan={seeCost ? 6 : 5} className="right">Installation, cabling, configuration & commissioning ({q.cameraCount} cameras, {q.cableMeters} m)</td><td className="num">{m(q.installationPrice)}</td></tr>
          {q.discountAmount > 0 && <tr><td colSpan={seeCost ? 6 : 5} className="right">Discount</td><td className="num">−{m(q.discountAmount)}</td></tr>}
          <tr><td colSpan={seeCost ? 6 : 5} className="right">Subtotal</td><td className="num">{m(q.subtotal)}</td></tr>
          <tr><td colSpan={seeCost ? 6 : 5} className="right">VAT {q.vatRate}%</td><td className="num">{m(q.vatAmount)}</td></tr>
          <tr><td colSpan={seeCost ? 6 : 5} className="right"><b>Total ({q.currency})</b></td><td className="num"><b>{m(q.total)}</b></td></tr>
        </tbody>
      </table>
      {seeCost && <p className="small"><b>Internal:</b> cost {m(q.equipmentCost + q.installationCost)} · gross profit {m(q.grossProfit)} ({q.marginPct}%)</p>}
      <div className="grid grid-cols-2 gap-6">
        <div><h3>Payment terms</h3><p style={{ whiteSpace: "pre-wrap" }}>{q.paymentTerms || "—"}</p></div>
        <div><h3>Warranty</h3><p style={{ whiteSpace: "pre-wrap" }}>{q.warrantyTerms || "—"}</p></div>
      </div>
    </div>
  );
}
