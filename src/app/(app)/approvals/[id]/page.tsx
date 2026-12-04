import { eq } from "drizzle-orm";
import Link from "next/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { decideApprovalAction } from "@/app/actions/approvals";
import { SubmitButton } from "@/components/SubmitButton";
import { Flash, PageHeader, StatusBadge } from "@/components/ui";
import { db } from "@/db";
import { approvals } from "@/db/schema";
import { enforceRoute } from "@/lib/auth";
import { APPROVAL_TYPES, OWNER_ONLY_APPROVALS, type ApprovalType } from "@/lib/constants";
import { fmtDate, money } from "@/lib/util";

type DealPayload = {
  customer: Record<string, string | null>;
  requirements: { summary: string };
  technicalProposal: { number: string; version: number; designSummary: string; technicalSpecs: string[]; assumptions: string[]; risks: string[] };
  equipmentList: { kind: string; description: string; purpose: string; quantity: number; unit: string; unitCost: number; unitPrice: number; lineCost: number; linePrice: number }[];
  estimatedCosts: { equipment: number; installation: number; total: number };
  sellingPrice: { subtotal: number; discount: number; vatRate: number; vat: number; total: number };
  profit: { grossProfit: number; marginPct: number };
  proposedTerms: { paymentTerms: string; warrantyTerms: string; proposedTimeline: string; otherTerms: string };
  communicationHistory: { at: string; direction: string; channel: string; status: string; subject: string; body: string }[];
};

function DealPackage({ p }: { p: DealPayload }) {
  return (
    <>
      <div className="grid g2">
        <div className="card">
          <h2>Customer details</h2>
          <dl className="kv">
            {Object.entries(p.customer).map(([k, v]) => (
              <Fragment key={k}><dt>{k}</dt><dd>{v || "—"}</dd></Fragment>
            ))}
          </dl>
          <h3 style={{ marginTop: 12 }}>Customer requirements</h3>
          <p>{p.requirements.summary || "—"}</p>
        </div>
        <div className="card">
          <h2>Commercials</h2>
          <dl className="kv">
            <dt>Equipment cost</dt><dd>{money(p.estimatedCosts.equipment)}</dd>
            <dt>Installation cost</dt><dd>{money(p.estimatedCosts.installation)}</dd>
            <dt>Total estimated cost</dt><dd><b>{money(p.estimatedCosts.total)}</b></dd>
            <dt>Discount</dt><dd>{money(p.sellingPrice.discount)}</dd>
            <dt>Selling price (ex VAT)</dt><dd><b>{money(p.sellingPrice.subtotal)}</b></dd>
            <dt>VAT ({p.sellingPrice.vatRate}%)</dt><dd>{money(p.sellingPrice.vat)}</dd>
            <dt>Total to customer</dt><dd><b>{money(p.sellingPrice.total)}</b></dd>
            <dt>Gross profit</dt><dd><b>{money(p.profit.grossProfit)}</b></dd>
            <dt>Profit margin</dt><dd><b>{p.profit.marginPct}%</b></dd>
          </dl>
          <h3 style={{ marginTop: 12 }}>Proposed terms</h3>
          <dl className="kv">
            <dt>Payment</dt><dd>{p.proposedTerms.paymentTerms || "—"}</dd>
            <dt>Warranty</dt><dd>{p.proposedTerms.warrantyTerms || "—"}</dd>
            <dt>Timeline</dt><dd>{p.proposedTerms.proposedTimeline || "—"}</dd>
            <dt>Other</dt><dd>{p.proposedTerms.otherTerms || "—"}</dd>
          </dl>
        </div>
      </div>
      <div className="card">
        <h2>Technical proposal – {p.technicalProposal.number} v{p.technicalProposal.version}</h2>
        <p>{p.technicalProposal.designSummary}</p>
        <ul>{p.technicalProposal.technicalSpecs.map((s, i) => <li key={i}>{s}</li>)}</ul>
        {p.technicalProposal.assumptions.length > 0 && <p className="small"><b>Assumptions:</b> {p.technicalProposal.assumptions.join("; ")}</p>}
        {p.technicalProposal.risks.length > 0 && <p className="small"><b>Risks:</b> {p.technicalProposal.risks.join("; ")}</p>}
        <h3 style={{ marginTop: 12 }}>Equipment list / bill of materials</h3>
        <table>
          <thead>
            <tr><th>Item</th><th>Purpose</th><th className="num">Qty</th><th className="num">Unit cost</th><th className="num">Unit price</th><th className="num">Line cost</th><th className="num">Line price</th></tr>
          </thead>
          <tbody>
            {p.equipmentList.map((i, idx) => (
              <tr key={idx}>
                <td>{i.description}</td><td className="small">{i.purpose}</td><td className="num">{i.quantity} {i.unit}</td>
                <td className="num">{money(i.unitCost)}</td><td className="num">{money(i.unitPrice)}</td><td className="num">{money(i.lineCost)}</td><td className="num">{money(i.linePrice)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h2>Customer communication history</h2>
        <div className="thread">
          {p.communicationHistory.map((m, i) => (
            <div key={i} className={`msg ${m.direction === "INBOUND" ? "in" : "out"}`}>
              <div className="meta">{m.at.slice(0, 16).replace("T", " ")} · {m.channel} · {m.status}{m.subject ? ` · ${m.subject}` : ""}</div>
              <pre>{m.body}</pre>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

export default async function ApprovalDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const user = await enforceRoute();
  const a = await db.query.approvals.findFirst({ where: eq(approvals.id, id), with: { lead: true, decidedBy: true } });
  if (!a) notFound();
  const payload = JSON.parse(a.payload);
  const type = a.type as ApprovalType;
  const canDecide = a.status === "PENDING" && user.permissions.includes(OWNER_ONLY_APPROVALS.includes(type) ? "approvals.decide_financial" : "approvals.decide");

  return (
    <>
      <PageHeader title={a.title} sub={`${APPROVAL_TYPES[type]} · requested by ${a.requestedBy} · ${fmtDate(a.createdAt)}`}>
        <StatusBadge status={a.status} />
        {a.lead && <Link className="btn secondary" href={`/sales/leads/${a.lead.id}`}>Open lead</Link>}
      </PageHeader>
      <Flash sp={sp} />
      {a.summary && <p className="muted">{a.summary}</p>}
      {a.decidedAt && (
        <div className="card">
          Decided by {a.decidedBy?.email ?? "—"} on {fmtDate(a.decidedAt)}. {a.decisionNote}
        </div>
      )}

      {type === "SALES_DEAL" && <DealPackage p={payload as DealPayload} />}

      {type === "PROJECT_ACTIVATION" && (
        <div className="card">
          <h2>Approval 2 – Project activation</h2>
          <p>The CCTV project workforce stays inactive until you review the handoff and use <b>AUTHORIZE PROJECT</b>.</p>
          <Link className="btn authorize" href={`/sales/handoffs/${payload.handoffId}`}>Review handoff &amp; AUTHORIZE PROJECT →</Link>
        </div>
      )}

      {type === "OUTBOUND_MESSAGE" && (
        <div className="card">
          <h2>{payload.channel} to {payload.to}</h2>
          {canDecide ? (
            <form action={decideApprovalAction}>
              <input type="hidden" name="approvalId" value={a.id} />
              <input type="hidden" name="back" value={`/approvals/${a.id}`} />
              {payload.channel === "EMAIL" && <div className="field"><label>Subject</label><input name="subject" defaultValue={payload.subject} /></div>}
              <div className="field"><label>Message (you may edit before approving)</label><textarea name="body" rows={10} defaultValue={payload.body} /></div>
              <div className="field"><label>Note (optional for approval, used as feedback otherwise)</label><input name="note" /></div>
              <div className="row">
                <SubmitButton className="ok" name="decision" value="APPROVED">Approve &amp; send</SubmitButton>
                <SubmitButton className="secondary" name="decision" value="REVISION_REQUESTED">Request revision</SubmitButton>
                <SubmitButton className="danger" name="decision" value="REJECTED">Reject</SubmitButton>
              </div>
            </form>
          ) : (
            <>
              {payload.subject && <p><b>{payload.subject}</b></p>}
              <pre>{payload.body}</pre>
            </>
          )}
        </div>
      )}

      {(type === "PROPOSAL_SEND" || type === "CAMPAIGN_LAUNCH") && (
        <div className="card">
          <h2>Details</h2>
          {type === "PROPOSAL_SEND" ? (
            <>
              <dl className="kv">
                <dt>Proposal</dt><dd><Link href={`/sales/proposals/${a.entityId}`}>{payload.proposalNumber}</Link></dd>
                <dt>Customer</dt><dd>{payload.customer} {payload.company ? `(${payload.company})` : ""}</dd>
                <dt>Total</dt><dd>{money(payload.total)}</dd>
                <dt>Gross profit</dt><dd>{money(payload.grossProfit)} ({payload.marginPct}%)</dd>
                <dt>Payment terms</dt><dd>{payload.paymentTerms || "—"}</dd>
                <dt>Warranty</dt><dd>{payload.warrantyTerms || "—"}</dd>
              </dl>
              <table style={{ marginTop: 10 }}>
                <tbody>
                  {payload.items.map((i: { description: string; qty: number; unitPrice: number; linePrice: number }, idx: number) => (
                    <tr key={idx}><td>{i.description}</td><td className="num">{i.qty}</td><td className="num">{money(i.unitPrice)}</td><td className="num">{money(i.linePrice)}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <>
              <p><b>Channel:</b> {payload.channel} · <b>Eligible recipients:</b> {payload.audienceCount} · <b>Link:</b> {payload.link}</p>
              <pre>{JSON.stringify(payload.content, null, 2)}</pre>
              <p><Link href={`/sales/campaigns/${a.entityId}`}>Open campaign →</Link></p>
            </>
          )}
        </div>
      )}

      {type === "QUOTATION_APPROVAL" && (
        <div className="card">
          <div className="row between">
            <h2 style={{ margin: 0 }}>Quotation {payload.number}</h2>
            <Link className="btn secondary" href={`/quotations/${payload.quotationId}`}>Open quotation</Link>
          </div>
          <dl className="kv" style={{ marginTop: 10 }}>
            <dt>Project</dt><dd>{payload.project}</dd>
            <dt>Client</dt><dd>{payload.client || "—"}</dd>
            <dt>Equipment</dt><dd>{money(payload.equipmentPrice)}</dd>
            <dt>Installation</dt><dd>{money(payload.installationPrice)}</dd>
            {payload.discountAmount > 0 && (<><dt>Discount</dt><dd>−{money(payload.discountAmount)} ({payload.discountReason})</dd></>)}
            <dt>Subtotal</dt><dd>{money(payload.subtotal)}</dd>
            <dt>VAT</dt><dd>{money(payload.vatAmount)}</dd>
            <dt>Total</dt><dd><b>{money(payload.total)}</b></dd>
            <dt>Gross profit</dt><dd>{money(payload.grossProfit)} ({payload.marginPct}%)</dd>
          </dl>
          {payload.warnings?.length > 0 && <div className="notice" style={{ marginTop: 10 }}>{payload.warnings.join(" ")}</div>}
          <table className="mt-2">
            <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {(payload.lines ?? []).map((l: { sku: string; description: string; qty: number; unit: string; unitPrice: number; linePrice: number }, i: number) => (
                <tr key={i}><td><b>{l.sku}</b> {l.description}</td><td className="num">{l.qty} {l.unit}</td><td className="num">{money(l.unitPrice)}</td><td className="num">{money(l.linePrice)}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="small muted" style={{ marginTop: 8 }}>Approving freezes the quotation’s prices; it is then ready for the client proposal. Nothing is sent to the client by this approval.</p>
        </div>
      )}

      {type === "DISCOUNT" && payload.quotationId && (
        <div className="card">
          <div className="row between">
            <h2 style={{ margin: 0 }}>Discount on {payload.number}</h2>
            <Link className="btn secondary" href={`/quotations/${payload.quotationId}`}>Open quotation</Link>
          </div>
          <dl className="kv" style={{ marginTop: 10 }}>
            <dt>Requested</dt><dd>{payload.type === "PCT" ? `${payload.value}%` : money(payload.value)}</dd>
            <dt>Reason</dt><dd>{payload.reason}</dd>
            <dt>Current subtotal</dt><dd>{money(payload.currentSubtotal)}</dd>
            <dt>Current margin</dt><dd>{payload.currentMarginPct}%</dd>
          </dl>
        </div>
      )}

      {type === "PROPOSAL_RELEASE" && payload.proposalId && (
        <div className="card">
          <div className="row between">
            <h2 style={{ margin: 0 }}>Proposal {payload.number}</h2>
            <span className="row">
              <a className="btn secondary" href={`/api/proposals/${payload.proposalId}/pdf`} target="_blank" rel="noreferrer">Preview PDF</a>
              <Link className="btn secondary" href={`/proposals/${payload.proposalId}`}>Open proposal</Link>
            </span>
          </div>
          <dl className="kv" style={{ marginTop: 10 }}>
            <dt>Title</dt><dd>{payload.title}</dd>
            <dt>Recipient</dt><dd>{payload.recipient}</dd>
            <dt>Quotation</dt><dd>{payload.quotation} · {money(payload.total)} · valid until {payload.validUntil}</dd>
          </dl>
          <h3 style={{ marginTop: 10 }}>Cover email</h3>
          <div className="small" style={{ whiteSpace: "pre-wrap" }}>{payload.coverMessage}</div>
          <p className="small muted" style={{ marginTop: 8 }}>Approving freezes and archives this version (PDF + fingerprint). It is sent only when someone clicks “Send to client”.</p>
        </div>
      )}

      {canDecide && type !== "OUTBOUND_MESSAGE" && (
        <div className="card">
          <h2>Decision</h2>
          <form action={decideApprovalAction}>
            <input type="hidden" name="approvalId" value={a.id} />
            <input type="hidden" name="back" value={`/approvals/${a.id}`} />
            <div className="field"><label>Note {type !== "PROJECT_ACTIVATION" ? "(required to reject or request revisions)" : "(required)"}</label><textarea name="note" rows={3} /></div>
            <div className="row">
              {type !== "PROJECT_ACTIVATION" && (
                <SubmitButton className="ok" name="decision" value="APPROVED" confirm={type === "SALES_DEAL" ? "Approve this sales deal? A project handoff will be prepared for your separate AUTHORIZE PROJECT decision." : undefined}>
                  Approve
                </SubmitButton>
              )}
              <SubmitButton className="secondary" name="decision" value="REVISION_REQUESTED">Request revisions</SubmitButton>
              <SubmitButton className="danger" name="decision" value="REJECTED">Reject</SubmitButton>
            </div>
          </form>
        </div>
      )}
      {a.status === "PENDING" && !canDecide && <div className="notice">{OWNER_ONLY_APPROVALS.includes(type) ? "Only the owner can decide this approval." : "Only the owner or an admin can decide this approval."}</div>}
    </>
  );
}
