import { AlertTriangle, CheckCircle2, Sparkles } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addLineAction, confirmAllAction, discountAction, lineAction, newRevisionAction, repriceAction, submitQuotationAction, termsAction, withdrawQuotationAction } from "@/app/actions/quotations";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { BOM_TO_ITEM_CATEGORIES, LINE_STATUS } from "@/lib/quotations/calc";
import { catalogForPicker, getQuotation, QUOTE_STATUS } from "@/lib/quotations/service";
import { proposalsForProject, PROPOSAL_STATUS } from "@/lib/proposals/service";
import { generateProposalFromQuotationAction } from "@/app/actions/proposals";
import { fmtDate } from "@/lib/util";

const METHOD: Record<string, string> = { MEMORY: "remembered match", SKU: "SKU in BOM line", AI: "AI suggestion", MANUAL: "chosen manually", ADDED: "added line", NONE: "" };

export default async function QuotationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const d = await getQuotation(id);
  if (!d) notFound();
  const { q, lines, discountRequests, blockers, warnings, pricesChangedSince } = d;
  const canEdit = d.editable && hasPermission(user, "quotations.manage");
  const seeCost = hasPermission(user, "pricing.view");
  const isOwner = hasPermission(user, "approvals.decide_financial");
  const catalog = canEdit ? await catalogForPicker() : [];
  const m = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("en-PH", { minimumFractionDigits: 2 }));
  const h = (
    <>
      <input type="hidden" name="quotationId" value={q.id} />
      <input type="hidden" name="version" value={q.version} />
    </>
  );
  const unconfirmed = lines.filter((l) => l.productId && !l.matchConfirmed && l.status !== "EXCLUDED").length;
  const st = QUOTE_STATUS[q.status];
  const props = q.status === "APPROVED" && hasPermission(user, "proposals.view") ? (await proposalsForProject(q.projectId)).filter((x) => x.quotationId === q.id && x.status !== "SUPERSEDED") : [];

  return (
    <>
      <PageHeader title={`${q.number} – ${q.project.name}`} sub={`${q.project.code}${q.project.client ? ` · ${q.project.client.name}` : ""} · from technical report ${q.report.code} · revision ${q.revision}`}>
        <span className={`badge ${st?.tone ?? ""}`}>{st?.label ?? q.status}</span>
        <Link className="btn secondary" href={`/technical/${q.technicalReportId}`}>Technical report</Link>
        <Link className="btn secondary" href={`/projects/${q.projectId}`}>Project</Link>
        <Link className="btn secondary" href={`/quotations/${q.id}/print`} target="_blank">Print</Link>
      </PageHeader>
      <Flash sp={sp} />

      {q.status === "PENDING_APPROVAL" && <div className="notice">Waiting for the owner’s decision{q.approvalId ? <> – <Link href={`/approvals/${q.approvalId}`}>open the approval</Link></> : null}. The quotation is locked.</div>}
      {q.status === "APPROVED" && <div className="flash ok">Approved by {q.approvedBy?.name ?? "the owner"} on {q.approvedAt ? fmtDate(q.approvedAt) : ""} · valid until {q.validUntil}. Prices are frozen.{q.decisionNote ? ` Note: ${q.decisionNote}` : ""}</div>}
      {q.status === "APPROVED" && hasPermission(user, "proposals.view") && (
        <div className="card row between">
          <span>
            <b>Client proposal:</b>{" "}
            {props.length ? props.map((x) => <Link key={x.id} href={`/proposals/${x.id}`} style={{ marginRight: 8 }}>{x.number} ({PROPOSAL_STATUS[x.status]?.label.toLowerCase()})</Link>) : <span className="muted">not prepared yet – the Proposal Agent picks this up automatically</span>}
          </span>
          {!props.length && hasPermission(user, "proposals.manage") && (
            <form action={generateProposalFromQuotationAction}><input type="hidden" name="quotationId" value={q.id} /><input type="hidden" name="back" value={`/quotations/${q.id}`} /><SubmitButton className="small">Prepare proposal</SubmitButton></form>
          )}
        </div>
      )}
      {["REVISION_REQUESTED", "REJECTED"].includes(q.status) && q.decisionNote && <div className="notice"><b>Owner:</b> {q.decisionNote}</div>}
      {canEdit && pricesChangedSince > 0 && <div className="notice">{pricesChangedSince} item price(s) changed since this draft was priced. Re-price to use current prices.</div>}

      <div className="grid g4">
        <div className="stat"><div className="label">Total (incl. VAT)</div><div className="value">{q.currency} {m(q.total)}</div><div className="hint">subtotal {m(q.subtotal)} + VAT {q.vatRate}%</div></div>
        <div className="stat"><div className="label">Equipment</div><div className="value">{m(q.equipmentPrice)}</div><div className="hint">{lines.filter((l) => l.status === "PRICED" || l.status === "NEEDS_CONFIRMATION").length} priced line(s)</div></div>
        <div className="stat"><div className="label">Installation</div><div className="value">{m(q.installationPrice)}</div><div className="hint">{q.cameraCount} cameras · {q.cableMeters} m cable</div></div>
        {seeCost ? (
          <div className="stat"><div className="label">Gross profit</div><div className="value">{m(q.grossProfit)}</div><div className="hint">{q.marginPct}% margin · cost {m(q.equipmentCost + q.installationCost)}</div></div>
        ) : (
          <div className="stat"><div className="label">Discount</div><div className="value">{m(q.discountAmount)}</div><div className="hint">{q.discountReason || "none"}</div></div>
        )}
      </div>

      {(blockers.length > 0 || warnings.length > 0) && (
        <div className="card mt-3">
          {blockers.length > 0 && (
            <>
              <h3 className="flex items-center gap-1 text-red-700"><AlertTriangle className="size-4" /> To fix before submitting ({blockers.length})</h3>
              <ul className="list-disc pl-5 text-sm">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
            </>
          )}
          {warnings.length > 0 && (
            <>
              <h3 style={{ marginTop: blockers.length ? 10 : 0 }}>Warnings</h3>
              <ul className="list-disc pl-5 text-sm text-amber-800">{warnings.map((b) => <li key={b}>{b}</li>)}</ul>
            </>
          )}
        </div>
      )}
      {blockers.length === 0 && canEdit && <div className="flash ok mt-3"><CheckCircle2 className="inline size-4" /> All lines are priced and confirmed – ready to submit for owner approval.</div>}

      <div className="card mt-3">
        <div className="row between">
          <h2 style={{ margin: 0 }}>Lines</h2>
          {canEdit && (
            <span className="row">
              {unconfirmed > 0 && (
                <form action={confirmAllAction}>{h}<SubmitButton className="small" confirm={`Confirm ${unconfirmed} suggested match(es)? Confirmed matches are remembered for future quotations.`}>Confirm {unconfirmed} suggested match(es)</SubmitButton></form>
              )}
              <form action={repriceAction}>{h}<SubmitButton className="small secondary">Re-price</SubmitButton></form>
            </span>
          )}
        </div>
        <div className="mt-2 overflow-x-auto">
          <table style={{ minWidth: 1100 }}>
            <thead>
              <tr>
                <th>BOM line</th><th className="num">BOM qty</th><th style={{ minWidth: 260 }}>Quoted item</th><th className="num">Qty</th>
                {seeCost && <th className="num">Unit cost</th>}{seeCost && <th className="num">Markup</th>}
                <th className="num">Unit price</th><th className="num">Amount</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const ls = LINE_STATUS[l.status];
                const cats = BOM_TO_ITEM_CATEGORIES[l.bomCategory] ?? BOM_TO_ITEM_CATEGORIES.OTHER;
                const options = [...catalog.filter((c) => cats.includes(c.category)), ...catalog.filter((c) => !cats.includes(c.category))];
                return (
                  <tr key={l.id} style={l.status === "EXCLUDED" || l.status === "NOTE" ? { opacity: 0.6 } : undefined}>
                    <td>
                      <b>{l.description}</b>
                      <div className="small muted">{l.bomCategory.toLowerCase()}{l.specification ? ` · ${l.specification}` : ""}</div>
                      {l.excludedReason && <div className="small">Excluded: {l.excludedReason}</div>}
                    </td>
                    <td className="num small">{l.bomQuantity ?? "—"} {l.bomUnit}</td>
                    <td>
                      {l.productId ? <div><b>{l.sku}</b> {l.itemName}</div> : l.status === "NOTE" ? <span className="muted small">not priced (note)</span> : <span className="text-red-700 small">not mapped</span>}
                      {l.matchMethod !== "NONE" && <div className="small muted">{l.matchMethod === "AI" && <Sparkles className="inline size-3" />} {METHOD[l.matchMethod]}{l.matchConfirmed ? " · confirmed" : ""}</div>}
                      {canEdit && l.status !== "NOTE" && l.status !== "EXCLUDED" && (
                        <form action={lineAction} className="row" style={{ marginTop: 4, flexWrap: "nowrap" }}>
                          {h}<input type="hidden" name="op" value="map" /><input type="hidden" name="lineId" value={l.id} />
                          <select name="productId" defaultValue={l.productId ?? ""} style={{ fontSize: 12, padding: "4px 6px", maxWidth: 230 }}>
                            <option value="">— choose item —</option>
                            {options.map((c) => <option key={c.id} value={c.id}>{cats.includes(c.category) ? "" : "· "}{c.sku} – {c.name} ({c.unit}{c.packQty ? `, ${c.packQty} ${c.packUnit}` : ""})</option>)}
                          </select>
                          <SubmitButton className="small secondary">Set</SubmitButton>
                        </form>
                      )}
                      {canEdit && l.productId && !l.matchConfirmed && l.status !== "EXCLUDED" && (
                        <form action={lineAction} style={{ marginTop: 4 }}>{h}<input type="hidden" name="op" value="confirm" /><input type="hidden" name="lineId" value={l.id} /><SubmitButton className="small">Confirm match</SubmitButton></form>
                      )}
                    </td>
                    <td className="num">
                      {l.quantity ?? "—"} {l.quantity !== null ? l.unit : ""}
                      {l.quantityOverride && <div className="small text-amber-700" title={l.overrideReason}>override: {l.overrideReason}</div>}
                      {canEdit && l.status !== "NOTE" && (
                        <details className="small" style={{ textAlign: "left" }}>
                          <summary>edit</summary>
                          <form action={lineAction} className="mt-1 space-y-1">
                            {h}<input type="hidden" name="op" value="qty" /><input type="hidden" name="lineId" value={l.id} />
                            <input name="quantity" type="number" step="any" min={0} placeholder="quantity" defaultValue={l.quantityOverride ? l.quantity ?? "" : ""} />
                            <input name="reason" placeholder="reason (required)" defaultValue={l.overrideReason} />
                            <SubmitButton className="small secondary">Set quantity</SubmitButton>
                          </form>
                          {l.quantityOverride && l.matchMethod !== "ADDED" && (
                            <form action={lineAction} className="mt-1">{h}<input type="hidden" name="op" value="qty" /><input type="hidden" name="lineId" value={l.id} /><input type="hidden" name="quantity" value="" /><SubmitButton className="small secondary">Back to BOM quantity</SubmitButton></form>
                          )}
                          {l.status === "EXCLUDED" ? (
                            <form action={lineAction} className="mt-1">{h}<input type="hidden" name="op" value="include" /><input type="hidden" name="lineId" value={l.id} /><SubmitButton className="small secondary">Include again</SubmitButton></form>
                          ) : l.matchMethod === "ADDED" ? (
                            <form action={lineAction} className="mt-1">{h}<input type="hidden" name="op" value="remove" /><input type="hidden" name="lineId" value={l.id} /><SubmitButton className="small secondary">Remove line</SubmitButton></form>
                          ) : (
                            <form action={lineAction} className="mt-1 space-y-1">{h}<input type="hidden" name="op" value="exclude" /><input type="hidden" name="lineId" value={l.id} /><input name="reason" placeholder="why exclude? (required)" /><SubmitButton className="small secondary">Exclude</SubmitButton></form>
                          )}
                        </details>
                      )}
                    </td>
                    {seeCost && <td className="num small">{m(l.unitCost)}{l.priceSource && <div className="muted">{l.priceSource.toLowerCase()}</div>}</td>}
                    {seeCost && <td className="num small">{l.markupPct !== null ? `${l.markupPct}%` : "—"}</td>}
                    <td className="num">{m(l.unitPrice)}</td>
                    <td className="num"><b>{m(l.linePrice)}</b></td>
                    <td className="small"><span className={`badge ${ls?.tone ?? ""}`}>{ls?.label ?? l.status}</span>{l.matchNote && <div className="muted" style={{ maxWidth: 220 }}>{l.matchNote}</div>}</td>
                  </tr>
                );
              })}
              <tr><td colSpan={seeCost ? 7 : 5} className="right">Equipment</td><td className="num"><b>{m(q.equipmentPrice)}</b></td><td /></tr>
              <tr><td colSpan={seeCost ? 7 : 5} className="right">Installation, cabling, configuration & commissioning<div className="small muted">{String(d.snapshot.installationFormula ?? "")}</div></td><td className="num"><b>{m(q.installationPrice)}</b></td><td /></tr>
              {q.discountAmount > 0 && <tr><td colSpan={seeCost ? 7 : 5} className="right">Discount ({q.discountType === "PCT" ? `${q.discountValue}%` : "amount"}) – {q.discountReason}</td><td className="num">−{m(q.discountAmount)}</td><td /></tr>}
              <tr><td colSpan={seeCost ? 7 : 5} className="right">Subtotal</td><td className="num"><b>{m(q.subtotal)}</b></td><td /></tr>
              <tr><td colSpan={seeCost ? 7 : 5} className="right">VAT {q.vatRate}%</td><td className="num">{m(q.vatAmount)}</td><td /></tr>
              <tr><td colSpan={seeCost ? 7 : 5} className="right"><b>Total ({q.currency})</b></td><td className="num"><b>{m(q.total)}</b></td><td /></tr>
            </tbody>
          </table>
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>Unit price = price in use × (1 + category markup). Prices priced {q.pricedAt ? fmtDate(q.pricedAt) : "—"}. Lines are value snapshots; approved quotations never change.</p>
      </div>

      {canEdit && (
        <div className="grid g2">
          <form action={addLineAction} className="card">
            {h}
            <h2>Add an item not in the BOM</h2>
            <div className="grid g2" style={{ gap: 10 }}>
              <Field label="Item"><select name="productId" required>{catalog.map((c) => <option key={c.id} value={c.id}>{c.sku} – {c.name} ({c.unit})</option>)}</select></Field>
              <Field label="Quantity"><input name="quantity" type="number" step="any" min={0} required /></Field>
            </div>
            <Field label="Reason (shown to the owner)"><input name="note" required /></Field>
            <SubmitButton className="secondary">Add line</SubmitButton>
          </form>
          <form action={discountAction} className="card">
            {h}
            <h2>Discount {isOwner ? "" : <span className="badge warn">needs owner approval</span>}</h2>
            <div className="grid g2" style={{ gap: 10 }}>
              <Field label="Type"><select name="type" defaultValue={q.discountType}><option value="NONE">No discount</option><option value="PCT">Percent</option><option value="AMOUNT">Amount</option></select></Field>
              <Field label="Value"><input name="value" type="number" step="0.01" min={0} defaultValue={q.discountValue || ""} /></Field>
            </div>
            <Field label="Reason"><input name="reason" defaultValue={q.discountReason} /></Field>
            <SubmitButton className="secondary">{isOwner ? "Apply discount" : "Request discount"}</SubmitButton>
            {discountRequests.length > 0 && (
              <ul className="small mt-2">{discountRequests.map((r) => <li key={r.id}><Link href={`/approvals/${r.id}`}>{r.title}</Link> – {r.status.toLowerCase()}</li>)}</ul>
            )}
          </form>
        </div>
      )}

      <form action={termsAction} className="card">
        {h}
        <h2>Terms</h2>
        <div className="grid g3" style={{ gap: 10 }}>
          <Field label="Payment terms"><textarea name="paymentTerms" rows={2} defaultValue={q.paymentTerms} disabled={!canEdit} /></Field>
          <Field label="Warranty"><textarea name="warrantyTerms" rows={2} defaultValue={q.warrantyTerms} disabled={!canEdit} /></Field>
          <Field label="Validity (days from approval)"><input name="validityDays" type="number" min={1} max={365} defaultValue={q.validityDays} disabled={!canEdit} /></Field>
        </div>
        <Field label="Internal notes for the owner"><textarea name="notes" rows={2} defaultValue={q.notes} disabled={!canEdit} /></Field>
        {canEdit && <SubmitButton className="secondary">Save terms</SubmitButton>}
      </form>

      {hasPermission(user, "quotations.manage") && (
        <div className="card row">
          {canEdit && (
            <form action={submitQuotationAction}>{h}<SubmitButton className="ok" confirm="Submit this quotation for the owner's approval? It will be locked." >Submit for owner approval</SubmitButton></form>
          )}
          {q.status === "PENDING_APPROVAL" && <form action={withdrawQuotationAction}>{h}<SubmitButton className="secondary" confirm="Withdraw the submission and return to draft?">Withdraw submission</SubmitButton></form>}
          {["APPROVED", "REJECTED", "DRAFT", "REVISION_REQUESTED"].includes(q.status) && (
            <form action={newRevisionAction}>{h}<SubmitButton className="secondary" confirm="Start a new revision from the latest validated technical report (with current prices)?">New revision</SubmitButton></form>
          )}
          {canEdit && blockers.length > 0 && <span className="small muted">Submission is blocked until the items above are fixed.</span>}
        </div>
      )}
    </>
  );
}
