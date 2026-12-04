/**
 * Mandatory owner approvals.
 *  APPROVAL 1 – SALES_DEAL: the owner approves / rejects / requests revisions on the full deal package.
 *  APPROVAL 2 – PROJECT_ACTIVATION: after deal approval a project handoff is prepared; the CCTV project
 *  workforce stays inactive until the owner performs the explicit AUTHORIZE PROJECT action.
 */
import { and, count, desc, eq, inArray, like } from "drizzle-orm";
import { db } from "@/db";
import { approvals, leads, messages, projectHandoffs, projects, proposals } from "@/db/schema";
import { changeProjectStatus, createProject, projectForLead } from "@/lib/projects";
import { audit } from "@/lib/security";
import { AGENT_KEYS, can, getAgent } from "@/lib/agents/registry";
import { createApproval, requesterLabel } from "@/lib/approvals";
import { addActivity, logExecution, notify } from "@/lib/log";
import { createTask } from "@/lib/tasks";
import { addDays, money, parseJson } from "@/lib/util";
import { changeStage } from "./leads";
import { parseRequirements, summarizeRequirements } from "./requirements";

export interface DealTerms {
  paymentTerms: string;
  warrantyTerms: string;
  proposedTimeline: string;
  otherTerms: string;
}

export async function submitDealForApproval(leadId: string, proposalId: string, terms: DealTerms, by: { userId?: string; agentKey?: string }) {
  if (by.agentKey) {
    const agent = await getAgent(by.agentKey);
    if (!agent || !can(agent, "deals.submit")) throw new Error("Agent is not permitted to submit deals");
  }
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId), with: { company: true, contact: true } });
  if (!lead) throw new Error("Lead not found");
  if (!["PROPOSAL_SENT", "NEGOTIATION"].includes(lead.stage)) throw new Error("A deal can be submitted once a proposal has been sent (Proposal Sent / Negotiation)");
  const p = await db.query.proposals.findFirst({ where: and(eq(proposals.id, proposalId), eq(proposals.leadId, leadId)), with: { items: true } });
  if (!p) throw new Error("Proposal not found for this lead");
  if (!["SENT", "CUSTOMER_ACCEPTED"].includes(p.status)) throw new Error("Only a sent or customer-accepted proposal can be submitted");

  const history = await db.query.messages.findMany({ where: eq(messages.leadId, leadId), orderBy: desc(messages.createdAt), limit: 40 });
  const req = parseRequirements(lead.requirements);
  const payload = {
    customer: {
      lead: lead.title,
      company: lead.company?.name ?? null,
      contact: lead.contact?.fullName ?? null,
      position: lead.contact?.position ?? null,
      email: lead.contact?.email ?? null,
      phone: lead.contact?.phone ?? null,
      address: lead.company?.address ?? req.siteAddress,
      source: lead.source,
    },
    requirements: { summary: summarizeRequirements(req), detail: req },
    technicalProposal: {
      number: p.number,
      version: p.version,
      designSummary: p.designSummary,
      technicalSpecs: parseJson<string[]>(p.technicalSpecs, []),
      assumptions: parseJson<string[]>(p.assumptions, []),
      risks: parseJson<string[]>(p.risks, []),
    },
    equipmentList: p.items.map((i) => ({ kind: i.kind, description: i.description, purpose: i.purpose, quantity: i.quantity, unit: i.unit, unitCost: i.unitCost, unitPrice: i.unitPrice, lineCost: i.lineCost, linePrice: i.linePrice })),
    estimatedCosts: { equipment: p.equipmentCost, installation: p.installationCost, total: p.equipmentCost + p.installationCost },
    sellingPrice: { subtotal: p.subtotal, discount: p.discount, vatRate: p.vatRate, vat: p.vatAmount, total: p.total },
    profit: { grossProfit: p.grossProfit, marginPct: p.marginPct },
    proposedTerms: terms,
    communicationHistory: history.reverse().map((m) => ({ at: m.createdAt.toISOString(), direction: m.direction, channel: m.channel, status: m.status, subject: m.subject, body: m.body.slice(0, 1500) })),
    proposalStatus: p.status,
  };

  const approval = await createApproval({
    type: "SALES_DEAL",
    title: `Deal: ${lead.company?.name ?? lead.title} – ${money(p.total)} (GP ${p.marginPct}%)`,
    summary: `${p.number} · ${p.cameraCount} cameras · cost ${money(p.equipmentCost + p.installationCost)} · price ${money(p.subtotal)} ex VAT`,
    payload,
    entityType: "proposal",
    entityId: p.id,
    leadId,
    requestedBy: await requesterLabel(by),
  });
  await changeStage(leadId, "AWAITING_OWNER_APPROVAL", { ...by, system: true }, `Deal submitted for owner approval (${p.number})`);
  const { cancelAutomatedFollowUps } = await import("@/lib/comms/optout");
  await cancelAutomatedFollowUps(leadId, "Deal awaiting owner approval");
  return approval;
}

/** Called after the owner approves APPROVAL 1. Prepares the project handoff and APPROVAL 2. */
export async function prepareHandoff(dealApprovalId: string) {
  const appr = await db.query.approvals.findFirst({ where: eq(approvals.id, dealApprovalId) });
  if (!appr || appr.type !== "SALES_DEAL" || appr.status !== "APPROVED") throw new Error("Deal approval not found or not approved");
  const payload = JSON.parse(appr.payload);
  const p = await db.query.proposals.findFirst({ where: eq(proposals.id, appr.entityId), with: { items: true, lead: { with: { company: true, contact: true } } } });
  if (!p) throw new Error("Proposal not found");

  const req = parseRequirements(p.lead.requirements);
  const [handoff] = await db
    .insert(projectHandoffs)
    .values({
      leadId: p.leadId,
      proposalId: p.id,
      dealApprovalId,
      customerInfo: JSON.stringify(payload.customer),
      approvedScope: `${p.designSummary}\n\nTechnical specifications:\n- ${parseJson<string[]>(p.technicalSpecs, []).join("\n- ")}`,
      approvedQuotation: JSON.stringify({ number: p.number, version: p.version, subtotal: p.subtotal, discount: p.discount, vatRate: p.vatRate, vat: p.vatAmount, total: p.total, grossProfit: p.grossProfit, marginPct: p.marginPct, terms: payload.proposedTerms }),
      equipmentRequirements: JSON.stringify(p.items.filter((i) => i.kind === "EQUIPMENT").map((i) => ({ description: i.description, quantity: i.quantity, unit: i.unit, purpose: i.purpose }))),
      installationRequirements: [
        `${p.cameraCount} camera point(s), approx. ${p.cableMeters} m cabling.`,
        req.siteAddress && `Site: ${req.siteAddress}`,
        req.existingCabling && `Existing cabling: ${req.existingCabling}`,
        ...parseJson<string[]>(p.assumptions, []).map((a) => `Assumption: ${a}`),
      ]
        .filter(Boolean)
        .join("\n"),
      plannedStartDate: addDays(new Date(), 7),
      durationDays: Math.max(1, Math.ceil(p.cameraCount / 6)),
      customerCommitments: [payload.proposedTerms?.paymentTerms && `Payment: ${payload.proposedTerms.paymentTerms}`, "Provide site access and power outlets at agreed locations.", "Designate an on-site contact person."]
        .filter(Boolean)
        .join("\n"),
    })
    .returning();

  await changeStage(p.leadId, "DEAL_APPROVED", { system: true }, "Owner approved the sales deal");

  // Link (or create) the project record and park it until AUTHORIZE PROJECT.
  let project = await projectForLead(p.leadId);
  if (!project) {
    project = await createProject(
      { name: `${p.lead.company?.name ?? p.lead.title} CCTV installation`, leadId: p.leadId, location: req.siteAddress, establishmentType: req.propertyType },
      { type: "SYSTEM", label: "deal approval" },
    );
  }
  await db.update(projects).set({ handoffId: handoff.id, contractValue: p.subtotal }).where(eq(projects.id, project.id));
  await db.update(proposals).set({ projectId: project.id }).where(eq(proposals.id, p.id));
  await changeProjectStatus(project.id, "AWAITING_AUTHORIZATION", { type: "SYSTEM", label: "deal approval", system: true }, "Owner approved the sales deal; handoff prepared");

  await createApproval({
    type: "PROJECT_ACTIVATION",
    title: `AUTHORIZE PROJECT: ${p.lead.company?.name ?? p.lead.title} – ${money(p.total)}`,
    summary: "Review the project handoff, then use AUTHORIZE PROJECT to create and activate the CCTV project.",
    payload: { handoffId: handoff.id, proposal: p.number, total: p.total },
    entityType: "handoff",
    entityId: handoff.id,
    leadId: p.leadId,
    projectId: project.id,
    amount: p.total,
    requestedBy: AGENT_KEYS.PROPOSAL,
  });
  await changeStage(p.leadId, "PROJECT_AWAITING_AUTHORIZATION", { system: true }, "Project handoff prepared – awaiting AUTHORIZE PROJECT");
  return handoff;
}

/** Standard installation task list created when a project is authorized for execution. */
export async function createExecutionTasks(projectId: string, start: Date, durationDays: number) {
  const template = [
    "Confirm site survey & final camera positions with customer",
    "Procure / reserve equipment per approved bill of materials",
    "Schedule installation team and confirm date with customer",
    "Cabling, mounting and camera installation",
    "Recorder (NVR/DVR) setup, storage & retention configuration",
    "Remote viewing / mobile app configuration",
    "Testing & commissioning (day/night image check)",
    "Customer orientation & handover documents",
    "Obtain customer acceptance sign-off",
  ];
  const { createTask: mk } = await import("@/lib/tasks");
  for (const [i, title] of template.entries()) {
    await mk({
      title,
      projectId,
      department: "CCTV_PROJECT",
      assigneeAgentKey: i === 0 || i >= 7 ? AGENT_KEYS.PROJECT_MANAGER : AGENT_KEYS.INSTALLATION_COORDINATOR,
      dueAt: addDays(start, Math.round((durationDays * i) / template.length)),
      createdBy: "AUTHORIZE PROJECT",
      dedupe: false,
    });
  }
}

/**
 * The explicit AUTHORIZE PROJECT action (owner only). Only here is the CCTV project created and the
 * CCTV project workforce activated for it.
 */
export async function authorizeProject(handoffId: string, owner: { id: string; email: string; permissions: string[] }) {
  if (!owner.permissions?.includes("approvals.decide_financial")) throw new Error("Only the owner can authorize projects");
  const h = await db.query.projectHandoffs.findFirst({ where: eq(projectHandoffs.id, handoffId), with: { lead: { with: { company: true } } } });
  if (!h) throw new Error("Handoff not found");
  if (h.status !== "AWAITING_AUTHORIZATION") throw new Error(`Handoff is ${h.status}`);
  if (h.lead.stage !== "PROJECT_AWAITING_AUTHORIZATION") throw new Error("Lead is not awaiting project authorization");
  const quote = JSON.parse(h.approvedQuotation) as { total: number; subtotal: number };
  const now = new Date();
  const start = h.plannedStartDate ?? addDays(now, 7);

  let existing = await projectForLead(h.leadId);
  if (existing?.executionAuthorizedAt) throw new Error(`Project ${existing.code} is already authorized`);
  if (!existing) {
    existing = await createProject({ name: `${h.lead.company?.name ?? h.lead.title} CCTV installation`, leadId: h.leadId }, { type: "USER", id: owner.id, label: owner.email });
  }
  const [project] = await db
    .update(projects)
    .set({
      handoffId: h.id,
      contractValue: quote.subtotal,
      startDate: start,
      targetEndDate: addDays(start, h.durationDays),
      executionAuthorizedBy: owner.email,
      executionAuthorizedAt: now,
    })
    .where(eq(projects.id, existing.id))
    .returning();
  await changeProjectStatus(project.id, "IN_PROGRESS", { type: "USER", id: owner.id, label: owner.email, system: true }, "AUTHORIZE PROJECT executed by the owner");

  await db.update(projectHandoffs).set({ status: "AUTHORIZED", authorizedBy: owner.email, authorizedAt: now }).where(eq(projectHandoffs.id, h.id));
  await db
    .update(approvals)
    .set({ status: "APPROVED", decidedById: owner.id, decidedAt: now, decisionNote: "AUTHORIZE PROJECT" })
    .where(and(eq(approvals.type, "PROJECT_ACTIVATION"), eq(approvals.entityId, h.id), inArray(approvals.status, ["PENDING", "REVISION_REQUESTED"])));

  await createExecutionTasks(project.id, start, h.durationDays);
  await changeStage(h.leadId, "PROJECT_ACTIVATED", { system: true, userId: owner.id }, `Project ${project.code} authorized by owner`);
  await addActivity(h.leadId, "APPROVAL", `AUTHORIZE PROJECT executed by ${owner.email}. Project ${project.code} activated for execution and the CCTV project workforce started.`, { userId: owner.id });
  await logExecution({ action: "project.authorize", status: "SUCCESS", entityType: "project", entityId: project.id, detail: `${project.code} by ${owner.email}` });
  await notify("IMPORTANT", "Project activated", `${project.code} – ${project.name}`, `/projects/${project.id}`);
  await audit({ actorType: "USER", actorId: owner.id, actorLabel: owner.email, action: "project.authorize", entityType: "project", entityId: project.id, projectId: project.id });
  return project;
}

export async function markWon(leadId: string, owner: { id: string; permissions: string[] }) {
  if (!owner.permissions.includes("approvals.decide_financial")) throw new Error("Only the owner can mark deals as won");
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead) throw new Error("Lead not found");
  if (!["DEAL_APPROVED", "PROJECT_AWAITING_AUTHORIZATION", "PROJECT_ACTIVATED"].includes(lead.stage))
    throw new Error("Only owner-approved deals can be marked Won");
  await changeStage(leadId, "WON", { system: true, userId: owner.id }, "Marked as won by owner");
}

/** Owner decisions on APPROVAL 1. */
export async function onDealDecision(approvalId: string, decision: "APPROVED" | "REJECTED" | "REVISION_REQUESTED", note: string, userId: string) {
  const appr = await db.query.approvals.findFirst({ where: eq(approvals.id, approvalId) });
  if (!appr || !appr.leadId) throw new Error("Approval not found");
  if (decision === "APPROVED") {
    await addActivity(appr.leadId, "APPROVAL", `Owner APPROVED the sales deal.${note ? ` Note: ${note}` : ""}`, { userId });
    await prepareHandoff(approvalId);
    return;
  }
  const p = await db.query.proposals.findFirst({ where: eq(proposals.id, appr.entityId) });
  if (decision === "REVISION_REQUESTED") {
    if (p) await db.update(proposals).set({ status: "REVISION_REQUESTED" }).where(eq(proposals.id, p.id));
    await changeStage(appr.leadId, "NEGOTIATION", { system: true, userId }, "Owner requested deal revisions");
    await createTask({ title: "Revise proposal per owner's notes", description: note, leadId: appr.leadId, assigneeAgentKey: AGENT_KEYS.PROPOSAL, priority: "HIGH", createdBy: "owner" });
    await addActivity(appr.leadId, "APPROVAL", `Owner requested revisions: ${note}`, { userId });
  } else {
    await changeStage(appr.leadId, "NEGOTIATION", { system: true, userId }, "Owner rejected the deal");
    await addActivity(appr.leadId, "APPROVAL", `Owner REJECTED the deal.${note ? ` Reason: ${note}` : ""}`, { userId });
    await createTask({ title: "Owner rejected deal – decide next step with customer", description: note, leadId: appr.leadId, priority: "HIGH", createdBy: "owner" });
  }
}

export async function onActivationDecision(approvalId: string, decision: "REJECTED" | "REVISION_REQUESTED", note: string, userId: string) {
  const appr = await db.query.approvals.findFirst({ where: eq(approvals.id, approvalId) });
  if (!appr || !appr.leadId) throw new Error("Approval not found");
  if (decision === "REJECTED") {
    await db.update(projectHandoffs).set({ status: "CANCELLED" }).where(eq(projectHandoffs.id, appr.entityId));
    const proj = await projectForLead(appr.leadId);
    if (proj && proj.status === "AWAITING_AUTHORIZATION")
      await changeProjectStatus(proj.id, "ON_HOLD", { type: "USER", id: userId, label: "owner", system: true }, `Project activation declined${note ? `: ${note}` : ""}`);
    await changeStage(appr.leadId, "DEAL_APPROVED", { system: true, userId }, "Project activation declined by owner");
    await addActivity(appr.leadId, "APPROVAL", `Owner declined project activation.${note ? ` ${note}` : ""}`, { userId });
  } else {
    await createTask({ title: "Update project handoff per owner's notes", description: note, leadId: appr.leadId, priority: "HIGH", createdBy: "owner" });
    await addActivity(appr.leadId, "APPROVAL", `Owner requested handoff changes: ${note}`, { userId });
  }
}

/** Saving an edited handoff re-opens APPROVAL 2 if changes were requested. */
export async function updateHandoff(handoffId: string, input: { approvedScope: string; installationRequirements: string; customerCommitments: string; plannedStartDate: Date | null; durationDays: number }) {
  const h = await db.query.projectHandoffs.findFirst({ where: eq(projectHandoffs.id, handoffId) });
  if (!h || h.status !== "AWAITING_AUTHORIZATION") throw new Error("Handoff cannot be edited");
  await db.update(projectHandoffs).set(input).where(eq(projectHandoffs.id, handoffId));
  await db
    .update(approvals)
    .set({ status: "PENDING", decisionNote: null, decidedAt: null, decidedById: null })
    .where(and(eq(approvals.type, "PROJECT_ACTIVATION"), eq(approvals.entityId, handoffId), eq(approvals.status, "REVISION_REQUESTED")));
}
