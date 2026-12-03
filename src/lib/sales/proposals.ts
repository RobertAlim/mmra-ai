/**
 * Sales Proposal Agent – coordinates the CCTV Solutions Engineer and the pricing engine to produce
 * technical proposals & quotations, and routes sending through the required approval.
 */
import { leadReachable } from "@/lib/comms/optout";
import { and, count, desc, eq, inArray, like, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { leads, proposalItems, proposals } from "@/db/schema";
import { AGENT_KEYS, can, getAgent, hasTool } from "@/lib/agents/registry";
import { cancelPendingApprovals, createApproval, requesterLabel } from "@/lib/approvals";
import { priceDesign, pricingReadiness } from "@/lib/cctv/pricing";
import { designCctvSystem } from "@/lib/cctv/solutions-engineer";
import { queueOutbound } from "@/lib/comms/outbound";
import { addActivity, logExecution } from "@/lib/log";
import { getSetting } from "@/lib/settings";
import { addDays, appUrl, errorMessage, money, parseJson, sign } from "@/lib/util";
import { scheduleProposalReminders } from "./followups";
import { changeStage } from "./leads";
import { pickChannel } from "./outreach";
import { missingForDesign, parseRequirements } from "./requirements";

const ACTIVE_STATUSES = ["DRAFT", "PENDING_SEND_APPROVAL", "SENT", "REVISION_REQUESTED", "CUSTOMER_ACCEPTED"];

async function nextNumber() {
  const year = new Date().getFullYear();
  const [{ n }] = await db.select({ n: count() }).from(proposals).where(like(proposals.number, `Q-${year}-%`));
  return `Q-${year}-${String(n + 1).padStart(4, "0")}`;
}

export function quotationLink(proposalId: string) {
  return `${appUrl()}/q/${proposalId}?s=${sign(`quote:${proposalId}`)}`;
}

export async function generateProposal(leadId: string, opts: { userId?: string; revisionNotes?: string } = {}) {
  const agent = await getAgent(AGENT_KEYS.PROPOSAL);
  if (!agent || !can(agent, "proposals.generate")) throw new Error("Sales Proposal Agent is inactive or lacks permission");
  const ready = await pricingReadiness();
  if (!ready.ok) throw new Error(`Pricing is not configured: ${ready.missing.join("; ")}`);

  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId), with: { company: true, contact: true } });
  if (!lead) throw new Error("Lead not found");
  if (["AWAITING_OWNER_APPROVAL", "DEAL_APPROVED", "PROJECT_AWAITING_AUTHORIZATION", "PROJECT_ACTIVATED", "WON", "LOST", "DISQUALIFIED"].includes(lead.stage))
    throw new Error(`Cannot generate a proposal while the lead is in stage ${lead.stage}`);
  const req = parseRequirements(lead.requirements);
  const missing = missingForDesign(req);
  if (missing.length) throw new Error(`Requirements incomplete: ${missing.join(", ")}`);

  if (["NEW_LEAD", "RESEARCHING", "CONTACTED", "INTERESTED", "QUALIFIED", "TECHNICAL_ASSESSMENT"].includes(lead.stage))
    await changeStage(leadId, "PROPOSAL_PREPARATION", { agentKey: agent.key, userId: opts.userId });

  const design = await designCctvSystem({ leadId, requirements: req, revisionNotes: opts.revisionNotes, proposalAgentKey: agent.key });
  const priced = await priceDesign({ lines: design.items, cableMeters: design.cableMeters });
  const pricing = await getSetting("pricing");

  // Supersede earlier working versions.
  const previous = await db.query.proposals.findMany({
    where: and(eq(proposals.leadId, leadId), inArray(proposals.status, ["DRAFT", "PENDING_SEND_APPROVAL", "REVISION_REQUESTED"])),
  });
  for (const p of previous) {
    await db.update(proposals).set({ status: "SUPERSEDED" }).where(eq(proposals.id, p.id));
    await cancelPendingApprovals("proposal", p.id, "Superseded by a new version");
  }
  const [{ n: versions }] = await db.select({ n: count() }).from(proposals).where(eq(proposals.leadId, leadId));

  const [proposal] = await db
    .insert(proposals)
    .values({
      number: await nextNumber(),
      leadId,
      version: versions + 1,
      designSummary: design.designSummary,
      technicalSpecs: JSON.stringify(design.technicalSpecs),
      assumptions: JSON.stringify(design.assumptions),
      risks: JSON.stringify(design.risks),
      cameraCount: priced.cameraCount,
      cableMeters: design.cableMeters,
      equipmentCost: priced.equipmentCost,
      equipmentPrice: priced.equipmentPrice,
      installationCost: priced.installationCost,
      installationPrice: priced.installationPrice,
      discount: 0,
      subtotal: priced.subtotal,
      vatRate: priced.vatRate,
      vatAmount: priced.vatAmount,
      total: priced.total,
      grossProfit: priced.grossProfit,
      marginPct: priced.marginPct,
      pricingSnapshot: JSON.stringify(priced.snapshot),
      paymentTerms: pricing.defaultPaymentTerms,
      warrantyTerms: pricing.defaultWarrantyTerms,
      validUntil: addDays(new Date(), pricing.quoteValidityDays),
      generatedBy: agent.key,
    })
    .returning();
  await db.insert(proposalItems).values(priced.lines.map((l) => ({ ...l, proposalId: proposal.id })));
  await db.update(leads).set({ estimatedValue: priced.subtotal }).where(eq(leads.id, leadId));
  await addActivity(
    leadId,
    "PROPOSAL",
    `Proposal ${proposal.number} v${proposal.version} prepared with the Technical Agent: ${priced.cameraCount} cameras, total ${money(priced.total)} (GP ${money(priced.grossProfit)}, ${priced.marginPct}%).${priced.warnings.length ? ` Warnings: ${priced.warnings.join("; ")}` : ""}`,
    { agentKey: agent.key, userId: opts.userId },
  );
  return proposal;
}

/** Owner-only commercial adjustments (discount/terms). Re-prices from the stored design lines. */
export async function updateCommercials(proposalId: string, input: { discount: number; paymentTerms: string; warrantyTerms: string }) {
  const p = await db.query.proposals.findFirst({ where: eq(proposals.id, proposalId), with: { items: true } });
  if (!p) throw new Error("Proposal not found");
  if (!["DRAFT", "REVISION_REQUESTED"].includes(p.status)) throw new Error("Only draft proposals can be changed");
  const lines = p.items.filter((i) => i.kind === "EQUIPMENT" && i.productId).map((i) => ({ productId: i.productId!, quantity: i.quantity, purpose: i.purpose }));
  const priced = await priceDesign({ lines, cableMeters: p.cableMeters, discount: input.discount });
  await db.delete(proposalItems).where(eq(proposalItems.proposalId, p.id));
  await db.insert(proposalItems).values(priced.lines.map((l) => ({ ...l, proposalId: p.id })));
  await db
    .update(proposals)
    .set({
      discount: priced.discount,
      equipmentCost: priced.equipmentCost,
      equipmentPrice: priced.equipmentPrice,
      installationCost: priced.installationCost,
      installationPrice: priced.installationPrice,
      subtotal: priced.subtotal,
      vatRate: priced.vatRate,
      vatAmount: priced.vatAmount,
      total: priced.total,
      grossProfit: priced.grossProfit,
      marginPct: priced.marginPct,
      pricingSnapshot: JSON.stringify(priced.snapshot),
      paymentTerms: input.paymentTerms,
      warrantyTerms: input.warrantyTerms,
      status: "DRAFT",
    })
    .where(eq(proposals.id, p.id));
  await db.update(leads).set({ estimatedValue: priced.subtotal }).where(eq(leads.id, p.leadId));
  await addActivity(p.leadId, "PROPOSAL", `Owner updated commercials on ${p.number}: discount ${money(priced.discount)}, total ${money(priced.total)}.`);
}

export async function requestProposalSend(proposalId: string, by: { userId?: string; agentKey?: string }) {
  const p = await db.query.proposals.findFirst({ where: eq(proposals.id, proposalId), with: { lead: { with: { contact: true, company: true } }, items: true } });
  if (!p) throw new Error("Proposal not found");
  if (p.status !== "DRAFT") throw new Error(`Proposal is ${p.status}; only drafts can be sent`);
  const sales = await getSetting("sales");
  if (!sales.proposalSendRequiresApproval) return sendProposal(proposalId, by);

  await db.update(proposals).set({ status: "PENDING_SEND_APPROVAL" }).where(eq(proposals.id, p.id));
  await createApproval({
    type: "PROPOSAL_SEND",
    title: `Send ${p.number} to ${p.lead.contact?.fullName ?? p.lead.title} – ${money(p.total)}`,
    summary: `${p.cameraCount} cameras · GP ${money(p.grossProfit)} (${p.marginPct}%)`,
    payload: {
      proposalNumber: p.number,
      customer: p.lead.contact?.fullName,
      company: p.lead.company?.name,
      total: p.total,
      subtotal: p.subtotal,
      grossProfit: p.grossProfit,
      marginPct: p.marginPct,
      items: p.items.map((i) => ({ description: i.description, qty: i.quantity, unitPrice: i.unitPrice, linePrice: i.linePrice })),
      paymentTerms: p.paymentTerms,
      warrantyTerms: p.warrantyTerms,
    },
    entityType: "proposal",
    entityId: p.id,
    leadId: p.leadId,
    requestedBy: by.agentKey || by.userId ? await requesterLabel(by) : AGENT_KEYS.PROPOSAL,
  });
  await addActivity(p.leadId, "APPROVAL", `Approval requested to send ${p.number}.`, by);
  return { status: "PENDING_APPROVAL" as const };
}

/** Sends an approved proposal to the customer (link to the customer-facing quotation). */
export async function sendProposal(proposalId: string, by: { userId?: string; agentKey?: string }) {
  const p = await db.query.proposals.findFirst({ where: eq(proposals.id, proposalId), with: { lead: { with: { contact: true, company: true } } } });
  if (!p) throw new Error("Proposal not found");
  const agent = await getAgent(AGENT_KEYS.PROPOSAL);
  const channel = await pickChannel(p.lead, (t) => (agent ? hasTool(agent, t) || ["email", "sms", "messenger"].includes(t) : true));
  if (!channel) throw new Error("No authorized & configured channel to send the proposal");
  const company = await getSetting("company");
  const link = quotationLink(p.id);
  const body =
    channel === "EMAIL"
      ? `Dear ${p.lead.contact?.fullName ?? "Customer"},\n\nThank you for the opportunity. Please find our CCTV proposal and quotation ${p.number} for ${p.lead.company?.name ?? "your site"}:\n${link}\n\nTotal: ${money(p.total, company.currency)} (valid until ${p.validUntil?.toISOString().slice(0, 10) ?? "—"}).\n\nWe'd be glad to walk you through the design or adjust it to your needs. Just reply to this email.\n\nBest regards,\n${company.name}${company.phone ? `\n${company.phone}` : ""}`
      : `Hi ${p.lead.contact?.fullName ?? ""}, here is our CCTV proposal ${p.number} (total ${money(p.total, company.currency)}): ${link} — reply with any questions. – ${company.name}`;
  const res = await queueOutbound({
    leadId: p.leadId,
    channel,
    subject: `Proposal ${p.number} – CCTV system for ${p.lead.company?.name ?? p.lead.title}`,
    body,
    purpose: "PROPOSAL",
    agentKey: AGENT_KEYS.PROPOSAL,
    userId: by.userId,
    proposalId: p.id,
    preApproved: true,
  });
  if (res.status !== "SENT") {
    await db.update(proposals).set({ status: "DRAFT" }).where(eq(proposals.id, p.id));
    throw new Error(`Proposal not sent: ${"reason" in res ? res.reason : res.status}`);
  }
  await db.update(proposals).set({ status: "SENT", sentAt: new Date() }).where(eq(proposals.id, p.id));
  await changeStage(p.leadId, "PROPOSAL_SENT", { system: true, agentKey: AGENT_KEYS.PROPOSAL }, `${p.number} sent via ${channel}`);
  await scheduleProposalReminders(p.leadId, p.id, channel);
  return { status: "SENT" as const };
}

export async function recordCustomerResponse(proposalId: string, accepted: boolean, note: string, userId: string) {
  const p = await db.query.proposals.findFirst({ where: eq(proposals.id, proposalId) });
  if (!p) throw new Error("Proposal not found");
  if (p.status !== "SENT") throw new Error("Only sent proposals can record a customer response");
  await db.update(proposals).set({ status: accepted ? "CUSTOMER_ACCEPTED" : "CUSTOMER_DECLINED" }).where(eq(proposals.id, p.id));
  await addActivity(p.leadId, "PROPOSAL", `Customer ${accepted ? "accepted (pending owner deal approval – no commitment made)" : "declined"} ${p.number}. ${note}`, { userId });
  const { cancelAutomatedFollowUps } = await import("@/lib/comms/optout");
  await cancelAutomatedFollowUps(p.leadId, `Customer ${accepted ? "accepted" : "declined"} proposal`);
  if (accepted) await changeStage(p.leadId, "NEGOTIATION", { userId, system: true }, "Customer accepted proposal – submit for owner approval");
}

export async function activeProposal(leadId: string) {
  return db.query.proposals.findFirst({
    where: and(eq(proposals.leadId, leadId), inArray(proposals.status, ACTIVE_STATUSES)),
    orderBy: desc(proposals.createdAt),
  });
}

/** Scheduled: prepare proposals for leads whose requirements are complete and who have no active proposal. */
export async function runProposalBatch(limit: number) {
  const agent = await getAgent(AGENT_KEYS.PROPOSAL);
  if (!agent || !can(agent, "proposals.generate")) return 0;
  if (!(await pricingReadiness()).ok) return 0;
  const candidates = await db.query.leads.findMany({
    where: and(inArray(leads.stage, ["TECHNICAL_ASSESSMENT"]), eq(leads.doNotContact, false), notInArray(leads.id, db.select({ id: proposals.leadId }).from(proposals).where(inArray(proposals.status, ACTIVE_STATUSES)))),
    limit,
  });
  let n = 0;
  for (const l of candidates) {
    if (missingForDesign(parseRequirements(l.requirements)).length) continue;
    if (!(await leadReachable(l))) continue;
    try {
      const proposal = await generateProposal(l.id);
      if (can(agent, "proposals.request_send")) await requestProposalSend(proposal.id, { agentKey: agent.key });
      await logExecution({ agentKey: agent.key, action: "proposal.generate", status: "SUCCESS", entityType: "proposal", entityId: proposal.id, detail: proposal.number });
      n++;
    } catch (e) {
      await logExecution({ agentKey: agent.key, action: "proposal.generate", status: "FAILED", detail: errorMessage(e), entityType: "lead", entityId: l.id });
    }
  }
  return n;
}

export function proposalLists(p: { technicalSpecs: string; assumptions: string; risks: string }) {
  return {
    specs: parseJson<string[]>(p.technicalSpecs, []),
    assumptions: parseJson<string[]>(p.assumptions, []),
    risks: parseJson<string[]>(p.risks, []),
  };
}
