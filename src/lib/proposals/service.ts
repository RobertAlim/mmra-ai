/**
 * Proposal Agent (Phase 7): approved quotation → client proposal → owner PROPOSAL_RELEASE → archive → send.
 *
 *  - Numbers in a proposal come only from the owner-approved quotation; the AI writes prose only and any
 *    AI text that mentions money is discarded.
 *  - AI unavailable → AI sections stay "to be written" and block submission.
 *  - Nothing reaches the client before the owner approves the release; sending is a separate, logged action.
 *  - The approved version is frozen: snapshot in the database + deterministic PDF archived in R2 with SHA-256.
 *  - Client acceptance moves the project to AWAITING_AUTHORIZATION; only AUTHORIZE PROJECT starts execution.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNull, like, max } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  agentMessages,
  approvals,
  clientContacts,
  clientProposals,
  messages,
  projects,
  proposalTemplates,
  quotationItems,
  quotations,
  siteInspections,
  technicalBomItems,
} from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, getAgent } from "@/lib/agents/registry";
import { enqueueTask, registerTaskHandler, TASK_TYPES } from "@/lib/agents/tasks";
import { aiConfigured, generateJson } from "@/lib/ai/provider";
import { cancelPendingApprovals, createApproval } from "@/lib/approvals";
import type { SessionUser } from "@/lib/auth";
import { emailStatus, sendEmail } from "@/lib/comms/transports";
import { notify } from "@/lib/log";
import { changeProjectStatus, logProjectActivity } from "@/lib/projects";
import { audit } from "@/lib/security";
import { getSetting } from "@/lib/settings";
import { objectInfo, putObject, r2Configured, buildObjectKey, presignedDownloadUrl } from "@/lib/storage/r2";
import { errorMessage, parseJson } from "@/lib/util";
import { renderProposalPdf } from "./pdf";
import { DEFAULT_TEMPLATE, fillPlaceholders, money, PENDING_MARK, sectionProblems, TemplateSectionSchema, type ProposalSection, type ProposalSnapshot, type TemplateSection } from "./template";

export type PropUser = Pick<SessionUser, "id" | "name" | "permissions">;
const has = (u: PropUser, p: string) => u.permissions.includes(p as never);
type Proposal = typeof clientProposals.$inferSelect;

export class ProposalError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const PROPOSAL_STATUS: Record<string, { label: string; tone: string }> = {
  DRAFT: { label: "Draft", tone: "mute" },
  PENDING_APPROVAL: { label: "Awaiting owner release", tone: "warn" },
  REVISION_REQUESTED: { label: "Revision requested", tone: "warn" },
  APPROVED: { label: "Approved – ready to send", tone: "ok" },
  SENT: { label: "Sent to client", tone: "ok" },
  ACCEPTED: { label: "Accepted by client", tone: "ok" },
  DECLINED: { label: "Declined by client", tone: "bad" },
  REJECTED: { label: "Rejected by owner", tone: "bad" },
  SUPERSEDED: { label: "Superseded", tone: "mute" },
};
const EDITABLE = ["DRAFT", "REVISION_REQUESTED"];
const OPEN = ["DRAFT", "PENDING_APPROVAL", "REVISION_REQUESTED", "APPROVED"];

// ───────────────────────── Templates ─────────────────────────

export async function ensureDefaultTemplate() {
  const existing = await db.query.proposalTemplates.findFirst({ where: eq(proposalTemplates.isDefault, true) });
  if (existing) return existing;
  const [t] = await db.insert(proposalTemplates).values({ name: DEFAULT_TEMPLATE.name, description: DEFAULT_TEMPLATE.description, sections: JSON.stringify(DEFAULT_TEMPLATE.sections), isDefault: true }).returning();
  return t;
}

export async function listTemplates() {
  await ensureDefaultTemplate();
  return db.query.proposalTemplates.findMany({ orderBy: [desc(proposalTemplates.isDefault), asc(proposalTemplates.name)] });
}

export async function saveTemplate(user: PropUser, id: string | null, input: { name: string; description: string; sections: unknown; isDefault: boolean; active: boolean }) {
  if (!has(user, "proposals.manage")) throw new ProposalError("You cannot manage proposal templates.", 403);
  if (!input.name.trim()) throw new ProposalError("Template name is required.");
  const parsed = z.array(TemplateSectionSchema).min(1).max(30).safeParse(input.sections);
  if (!parsed.success) throw new ProposalError(`Section ${Number(parsed.error.issues[0].path[0]) + 1}: ${parsed.error.issues[0].message}`);
  const keys = parsed.data.map((s) => s.key);
  if (new Set(keys).size !== keys.length) throw new ProposalError("Section keys must be unique.");
  for (const s of parsed.data) if (s.kind === "AUTO" && !s.auto) throw new ProposalError(`“${s.title}”: choose what the automatic section shows.`);
  if (input.isDefault) await db.update(proposalTemplates).set({ isDefault: false });
  const values = { name: input.name.trim(), description: input.description.trim(), sections: JSON.stringify(parsed.data), isDefault: input.isDefault, active: input.active || input.isDefault };
  let tid = id;
  if (id) await db.update(proposalTemplates).set(values).where(eq(proposalTemplates.id, id));
  else tid = (await db.insert(proposalTemplates).values({ ...values, createdBy: user.name }).returning())[0].id;
  if (!(await db.query.proposalTemplates.findFirst({ where: eq(proposalTemplates.isDefault, true) }))) await db.update(proposalTemplates).set({ isDefault: true, active: true }).where(eq(proposalTemplates.id, tid!));
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: id ? "proposal_template.update" : "proposal_template.create", entityType: "proposal_template", entityId: tid! });
  return tid!;
}

// ───────────────────────── Context ─────────────────────────

async function contextFor(quotationId: string) {
  const q = await db.query.quotations.findFirst({ where: eq(quotations.id, quotationId), with: { project: { with: { client: true, siteContact: true } }, report: true } });
  if (!q) throw new ProposalError("Quotation not found", 404);
  const [lines, company, contacts, insp, bom] = await Promise.all([
    db.query.quotationItems.findMany({ where: eq(quotationItems.quotationId, q.id), orderBy: (t, { asc }) => asc(t.sortOrder) }),
    getSetting("company"),
    q.project.clientId ? db.query.clientContacts.findMany({ where: and(eq(clientContacts.clientId, q.project.clientId), isNull(clientContacts.deletedAt)) }) : Promise.resolve([]),
    db.query.siteInspections.findFirst({ where: eq(siteInspections.id, q.report.inspectionId) }),
    db.query.technicalBomItems.findMany({ where: eq(technicalBomItems.reportId, q.technicalReportId) }),
  ]);
  const priced = lines.filter((l) => l.status === "PRICED");
  return { q, project: q.project, report: q.report, lines, priced, company, contacts, insp, bom };
}
type Ctx = Awaited<ReturnType<typeof contextFor>>;

function placeholderValues(ctx: Ctx, recipientName: string) {
  const { q, project, company } = ctx;
  return {
    "client.name": project.client?.name ?? project.name,
    "client.contact": recipientName,
    "project.name": project.name,
    "project.code": project.code,
    "project.location": project.location,
    "company.name": company.name,
    "company.phone": company.phone,
    "company.email": company.email,
    "quotation.number": q.number,
    "quotation.total": money(q.total, q.currency),
    "quotation.validUntil": q.validUntil,
    cameras: String(q.cameraCount),
    date: new Date().toLocaleDateString("en-PH", { year: "numeric", month: "long", day: "numeric", timeZone: company.timezone }),
  } as Record<string, string>;
}

function autoBody(kind: string, intro: string, ctx: Ctx) {
  const { q, report, insp, priced } = ctx;
  if (kind === "SITE") {
    const calc = parseJson<{ cameras?: { byArea?: { area: string; areaType: string; planned: number }[] }; cabling?: { totalM?: number } }>(report.calculations, {});
    const areas = calc.cameras?.byArea ?? [];
    return [
      intro,
      `A ${insp?.inspectionType === "REMOTE" ? "remote" : "site"} inspection${insp?.inspectionDate ? ` on ${insp.inspectionDate}` : ""} (${insp?.code ?? ""}) and technical assessment ${report.code} were completed.`,
      areas.length ? `Areas covered:\n${areas.map((a) => `- ${a.area} (${a.areaType.toLowerCase()}): ${a.planned} camera position(s)`).join("\n")}` : "",
      calc.cabling?.totalM ? `Measured cable routes total approximately ${calc.cabling.totalM} m.` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  if (kind === "SCOPE") {
    return [
      intro,
      priced.map((l) => `- ${l.quantity} ${l.unit} ${l.itemName || l.description}`).join("\n"),
      `- Installation, cabling, configuration, testing and commissioning for ${q.cameraCount} camera point(s)`,
      "- Orientation of your staff on viewing and playback",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (kind === "PRICING") return intro || `The investment for the system described above, per quotation ${q.number}:`;
  if (kind === "TERMS")
    return [intro, `Payment terms: ${q.paymentTerms || "to be agreed"}`, `Warranty: ${q.warrantyTerms || "to be agreed"}`, `Validity: this proposal and quotation ${q.number} are valid until ${q.validUntil}.`, "Any work outside the scope above will be quoted separately."]
      .filter(Boolean)
      .join("\n");
  return intro;
}

const AiSectionsSchema = z.object({ sections: z.record(z.string(), z.string().max(6000)) });
const MONEY_RE = /(₱|\bPHP\b|\bphp\b|\bpesos?\b|\$\s?\d)/;

/** Drafts AI sections from facts only. Returns text per key, or a note why a section stays pending. */
async function draftAiSections(ctx: Ctx, aiSections: TemplateSection[], recipientName: string) {
  const out = new Map<string, { body?: string; note?: string }>();
  if (!aiSections.length) return { out, status: "COMPLETED", note: "" };
  const agent = await getAgent(AGENT_KEYS.PROPOSAL);
  if (!aiConfigured() || !agent?.active) {
    const note = !aiConfigured() ? "AI is not configured" : "Proposal Agent is inactive";
    for (const s of aiSections) out.set(s.key, { note });
    return { out, status: "UNAVAILABLE", note };
  }
  const { q, project, report, priced } = ctx;
  const analysis = parseJson<{ summary?: string; areaFindings?: { area: string; observations: string[]; cameraRecommendations: { cameraType: string; resolution: string; mounting: string; purpose: string }[] }[]; recommendations?: string[] }>(report.analysis, {});
  const facts = {
    client: project.client?.name ?? "",
    recipient: recipientName,
    establishmentType: project.establishmentType,
    location: project.location,
    statedRequirements: parseJson<Record<string, unknown>>(project.requirements, {}),
    technicalSummary: report.summary,
    areaFindings: analysis.areaFindings ?? [],
    recommendations: analysis.recommendations ?? [],
    reviewerNotes: report.reviewerNotes,
    cameras: q.cameraCount,
    equipment: priced.map((l) => ({ item: l.itemName || l.description, quantity: l.quantity, unit: l.unit, category: l.bomCategory })),
  };
  try {
    const { data } = await generateJson(
      {
        purpose: "proposal_writing",
        agentKey: agent.key,
        agentTier: agent.modelTier,
        refs: { projectId: project.id },
        maxTokens: 2500,
        system: await buildSystemPrompt(
          agent,
          "TASK: Write sections of a client-facing CCTV proposal. Use only the facts provided. Never mention prices, amounts, currencies, discounts or delivery dates. Do not invent certifications, experience, brands, guarantees or site conditions. Plain professional English, short paragraphs, no markdown headings.",
        ),
        prompt: `FACTS:\n${JSON.stringify(facts)}\n\nWRITE THESE SECTIONS:\n${aiSections.map((s) => `- key "${s.key}" (${s.title}): ${s.body}`).join("\n")}\n\nReturn JSON: {"sections": {"<key>": "<text>"}}`,
      },
      AiSectionsSchema,
    );
    let rejected = 0;
    for (const s of aiSections) {
      const text = data.sections[s.key]?.trim();
      if (!text) out.set(s.key, { note: "AI returned nothing for this section" });
      else if (MONEY_RE.test(text)) {
        rejected++;
        out.set(s.key, { note: "AI text mentioned money and was discarded – prices come only from the quotation" });
      } else out.set(s.key, { body: text });
    }
    const missing = aiSections.filter((s) => !out.get(s.key)?.body).length;
    return { out, status: missing ? "PARTIAL" : "COMPLETED", note: rejected ? `${rejected} AI section(s) discarded` : "" };
  } catch (e) {
    const note = `AI drafting failed: ${errorMessage(e)}`;
    for (const s of aiSections) out.set(s.key, { note });
    return { out, status: "FAILED", note };
  }
}

async function buildSections(ctx: Ctx, template: TemplateSection[], recipientName: string) {
  const values = placeholderValues(ctx, recipientName);
  const ai = await draftAiSections(ctx, template.filter((s) => s.kind === "AI"), recipientName);
  const sections: ProposalSection[] = template.map((t) => {
    const title = fillPlaceholders(t.title, values).text;
    if (t.kind === "AUTO") return { key: t.key, title, kind: "AUTO", auto: t.auto, body: fillPlaceholders(autoBody(t.auto ?? "", t.body, ctx), values).text, source: "AUTO" };
    if (t.kind === "AI") {
      const r = ai.out.get(t.key);
      return r?.body
        ? { key: t.key, title, kind: "AI", auto: null, body: r.body, source: "AI" }
        : { key: t.key, title, kind: "AI", auto: null, body: `${PENDING_MARK}\n(${t.body})`, source: "PENDING", note: r?.note ?? "" };
    }
    const filled = fillPlaceholders(t.body, values);
    return { key: t.key, title, kind: "TEXT", auto: null, body: filled.text, source: filled.text.includes(PENDING_MARK) ? "PENDING" : "TEMPLATE" };
  });
  return { sections, aiStatus: ai.status, aiNote: ai.note };
}

// ───────────────────────── Generate ─────────────────────────

async function nextNumber() {
  const year = new Date().getFullYear();
  const [{ n }] = await db.select({ n: count() }).from(clientProposals).where(like(clientProposals.number, `PRP-${year}-%`));
  return `PRP-${year}-${String(Number(n) + 1).padStart(4, "0")}`;
}

export async function generateProposal(quotationId: string, actor: { user?: PropUser }, templateId?: string) {
  if (actor.user && !has(actor.user, "proposals.manage")) throw new ProposalError("You cannot prepare proposals.", 403);
  const ctx = await contextFor(quotationId);
  const { q, project } = ctx;
  if (q.status !== "APPROVED") throw new ProposalError("A proposal can only be prepared from an owner-approved quotation.");
  const open = await db.query.clientProposals.findFirst({ where: and(eq(clientProposals.quotationId, q.id), inArray(clientProposals.status, OPEN)) });
  if (open) return open;
  const template = templateId
    ? await db.query.proposalTemplates.findFirst({ where: and(eq(proposalTemplates.id, templateId), eq(proposalTemplates.active, true)) })
    : await ensureDefaultTemplate();
  if (!template) throw new ProposalError("Template not found");

  // Older open proposals for the project are replaced.
  for (const o of await db.query.clientProposals.findMany({ where: and(eq(clientProposals.projectId, project.id), inArray(clientProposals.status, OPEN)) })) {
    await db.update(clientProposals).set({ status: "SUPERSEDED", shareToken: null }).where(eq(clientProposals.id, o.id));
    await cancelPendingApprovals("client_proposal", o.id, "Superseded by a new proposal");
  }

  const primary = ctx.contacts.find((c) => c.isPrimary && c.email) ?? ctx.contacts.find((c) => c.email) ?? null;
  const site = project.siteContact && project.siteContact.email ? project.siteContact : null;
  const recipient = primary ?? site;
  const recipientName = recipient?.fullName ?? "";
  const built = await buildSections(ctx, parseJson<TemplateSection[]>(template.sections, []), recipientName);
  const [{ rev }] = await db.select({ rev: max(clientProposals.revision) }).from(clientProposals).where(eq(clientProposals.projectId, project.id));
  const label = actor.user?.name ?? "Proposal Agent";
  let row: Proposal | undefined;
  for (let attempt = 0; attempt < 3 && !row; attempt++) {
    try {
      [row] = await db
        .insert(clientProposals)
        .values({
          number: await nextNumber(),
          projectId: project.id,
          quotationId: q.id,
          templateId: template.id,
          revision: (rev ?? 0) + 1,
          title: `CCTV Security System Proposal – ${project.client?.name ?? project.name}`,
          sections: JSON.stringify(built.sections),
          recipientContactId: recipient?.id ?? null,
          recipientName,
          recipientEmail: recipient?.email ?? "",
          coverMessage: `Dear ${recipientName || "Sir/Madam"},\n\nPlease find attached our proposal for the CCTV security system for ${project.client?.name ?? project.name}. You can also view it online using the link below.\n\nWe would be glad to walk you through it. Simply reply to this email with any questions.\n\nBest regards,\n${ctx.company.name}${ctx.company.phone ? `\n${ctx.company.phone}` : ""}`,
          aiStatus: built.aiStatus,
          aiNote: built.aiNote,
          createdBy: label,
        })
        .returning();
    } catch (e) {
      if (attempt === 2 || !String(e).includes("unique")) throw e;
    }
  }
  const p = row!;
  if (project.status === "QUOTATION") await changeProjectStatus(project.id, "PROPOSAL", { type: "AGENT", id: AGENT_KEYS.PROPOSAL, label: "Proposal Agent", system: true }, `proposal ${p.number}`);
  const problems = sectionProblems(built.sections);
  await logProjectActivity(project.id, "AGENT", `Proposal Agent drafted ${p.number} from quotation ${q.number} (AI ${built.aiStatus.toLowerCase()}).${problems.length ? ` ${problems.length} section(s) need attention.` : ""}`, { type: "AGENT", id: AGENT_KEYS.PROPOSAL, label: "Proposal Agent" });
  await db.insert(agentMessages).values({ fromAgentKey: AGENT_KEYS.PROPOSAL, toAgentKey: AGENT_KEYS.CEO, projectId: project.id, kind: "RESULT", content: JSON.stringify({ proposalId: p.id, number: p.number, needsHuman: "Review and submit for owner release" }) });
  for (const roleKey of ["OWNER", "ADMIN"]) await notify("IMPORTANT", `Draft proposal ${p.number}`, `${project.code} – ${project.name}: review and submit for release.`, `/proposals/${p.id}`, { roleKey });
  await audit({ actorType: actor.user ? "USER" : "AGENT", actorId: actor.user?.id ?? AGENT_KEYS.PROPOSAL, actorLabel: label, action: "proposal.generate", entityType: "client_proposal", entityId: p.id, projectId: project.id });
  return p;
}

registerTaskHandler(TASK_TYPES.PROPOSAL_PREP, async (task) => {
  const { quotationId } = parseJson<{ quotationId?: string }>(task.payload, {});
  if (!quotationId) throw new Error("Task payload has no quotationId");
  const p = await generateProposal(quotationId, {});
  return `${p.number} drafted`;
});

export async function queueProposalPrep(quotationId: string, projectId: string) {
  return enqueueTask({ agentKey: AGENT_KEYS.PROPOSAL, type: TASK_TYPES.PROPOSAL_PREP, payload: { quotationId }, projectId, createdBy: "system", dedupeKey: `quotation:${quotationId}`, priority: 4 });
}

// ───────────────────────── Editing ─────────────────────────

async function editable(user: PropUser, id: string, baseVersion?: number) {
  if (!has(user, "proposals.manage")) throw new ProposalError("You cannot edit proposals.", 403);
  const p = await db.query.clientProposals.findFirst({ where: eq(clientProposals.id, id) });
  if (!p) throw new ProposalError("Proposal not found", 404);
  if (!EDITABLE.includes(p.status)) throw new ProposalError(`Proposal is ${PROPOSAL_STATUS[p.status]?.label.toLowerCase() ?? p.status} and cannot be edited.`);
  if (baseVersion !== undefined && baseVersion !== p.version) throw new ProposalError("The proposal changed since you opened it – reload and try again.", 409);
  return p;
}

const bump = (p: Proposal) => p.version + 1;

export async function updateSection(user: PropUser, id: string, key: string, input: { title: string; body: string }, baseVersion?: number) {
  const p = await editable(user, id, baseVersion);
  const sections = parseJson<ProposalSection[]>(p.sections, []);
  const s = sections.find((x) => x.key === key);
  if (!s) throw new ProposalError("Section not found");
  if (!input.title.trim()) throw new ProposalError("Section title is required.");
  s.title = input.title.trim().slice(0, 120);
  s.body = input.body.slice(0, 12000);
  s.source = s.body.includes(PENDING_MARK) ? "PENDING" : s.kind === "AUTO" ? "AUTO" : "EDITED";
  delete s.note;
  await db.update(clientProposals).set({ sections: JSON.stringify(sections), version: bump(p) }).where(eq(clientProposals.id, p.id));
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "proposal.section_edit", entityType: "client_proposal", entityId: p.id, projectId: p.projectId, detail: { key } });
}

export async function redraftSection(user: PropUser, id: string, key: string) {
  const p = await editable(user, id);
  const sections = parseJson<ProposalSection[]>(p.sections, []);
  const s = sections.find((x) => x.key === key);
  if (!s || s.kind !== "AI") throw new ProposalError("Only AI sections can be redrafted.");
  const template = p.templateId ? await db.query.proposalTemplates.findFirst({ where: eq(proposalTemplates.id, p.templateId) }) : null;
  const t = parseJson<TemplateSection[]>(template?.sections ?? JSON.stringify(DEFAULT_TEMPLATE.sections), []).find((x) => x.key === key) ?? { key, title: s.title, kind: "AI" as const, body: "Write this section from the facts.", auto: null };
  const ctx = await contextFor(p.quotationId);
  const r = (await draftAiSections(ctx, [t], p.recipientName)).out.get(key);
  if (!r?.body) throw new ProposalError(r?.note || "AI could not draft this section.");
  s.body = r.body;
  s.source = "AI";
  delete s.note;
  await db.update(clientProposals).set({ sections: JSON.stringify(sections), version: bump(p) }).where(eq(clientProposals.id, p.id));
}

export async function updateRecipient(user: PropUser, id: string, input: { contactId: string | null; name: string; email: string; coverMessage: string }) {
  const p = await editable(user, id);
  let name = input.name.trim();
  let email = input.email.trim();
  if (input.contactId) {
    const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.id, input.contactId) });
    if (!c) throw new ProposalError("Contact not found");
    name = name || c.fullName;
    email = email || c.email;
  }
  if (email && !z.string().email().safeParse(email).success) throw new ProposalError("Recipient email is not valid.");
  // Keep the greeting placeholder in sync with the recipient.
  const sections = parseJson<ProposalSection[]>(p.sections, []).map((s) => (p.recipientName && s.body.includes(`Dear ${p.recipientName},`) ? { ...s, body: s.body.replace(`Dear ${p.recipientName},`, `Dear ${name},`) } : s));
  await db
    .update(clientProposals)
    .set({ recipientContactId: input.contactId, recipientName: name, recipientEmail: email, coverMessage: input.coverMessage.slice(0, 5000), sections: JSON.stringify(sections), version: bump(p) })
    .where(eq(clientProposals.id, p.id));
}

// ───────────────────────── Release approval ─────────────────────────

export async function proposalBlockers(p: Proposal) {
  const blockers = sectionProblems(parseJson<ProposalSection[]>(p.sections, []));
  if (!p.recipientEmail) blockers.push("Choose a recipient with an email address.");
  const q = await db.query.quotations.findFirst({ where: eq(quotations.id, p.quotationId) });
  const { timezone } = await getSetting("company");
  const today = new Date().toLocaleDateString("en-CA", { timeZone: timezone });
  if (!q || q.status !== "APPROVED") blockers.push("The quotation is no longer the approved quotation – prepare a new proposal from the current one.");
  else if (q.validUntil && q.validUntil < today) blockers.push(`Quotation ${q.number} expired on ${q.validUntil} – start a new quotation revision.`);
  if (!p.coverMessage.trim()) blockers.push("Write the cover email.");
  return blockers;
}

export async function submitForRelease(user: PropUser, id: string, baseVersion?: number) {
  const p = await editable(user, id, baseVersion);
  const blockers = await proposalBlockers(p);
  if (blockers.length) throw new ProposalError(`Cannot submit: ${blockers.join(" ")}`);
  const ctx = await contextFor(p.quotationId);
  const appr = await createApproval({
    type: "PROPOSAL_RELEASE",
    title: `Release ${p.number} to ${ctx.project.client?.name ?? ctx.project.name}: ${money(ctx.q.total, ctx.q.currency)}`,
    summary: `Recipient ${p.recipientName} <${p.recipientEmail}> · quotation ${ctx.q.number}`,
    payload: { proposalId: p.id, number: p.number, title: p.title, recipient: `${p.recipientName} <${p.recipientEmail}>`, quotation: ctx.q.number, total: ctx.q.total, currency: ctx.q.currency, validUntil: ctx.q.validUntil, coverMessage: p.coverMessage },
    entityType: "client_proposal",
    entityId: p.id,
    projectId: p.projectId,
    amount: ctx.q.total,
    requestedBy: user.name,
  });
  await db.update(clientProposals).set({ status: "PENDING_APPROVAL", approvalId: appr.id, version: bump(p) }).where(eq(clientProposals.id, p.id));
  await logProjectActivity(p.projectId, "APPROVAL", `Proposal ${p.number} submitted for the owner's final release approval by ${user.name}.`, { type: "USER", id: user.id, label: user.name });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "proposal.submit", entityType: "client_proposal", entityId: p.id, projectId: p.projectId });
  return appr;
}

export async function withdrawRelease(user: PropUser, id: string) {
  if (!has(user, "proposals.manage")) throw new ProposalError("You cannot edit proposals.", 403);
  const p = await db.query.clientProposals.findFirst({ where: eq(clientProposals.id, id) });
  if (!p || p.status !== "PENDING_APPROVAL") throw new ProposalError("Only a proposal awaiting release can be withdrawn.");
  await cancelPendingApprovals("client_proposal", p.id, `Withdrawn by ${user.name}`);
  await db.update(clientProposals).set({ status: "DRAFT", approvalId: null, version: bump(p) }).where(eq(clientProposals.id, p.id));
}

async function snapshotFor(p: Proposal, approvedAt: Date): Promise<ProposalSnapshot> {
  const ctx = await contextFor(p.quotationId);
  const { q, project, company } = ctx;
  return {
    number: p.number,
    revision: p.revision,
    title: p.title,
    date: approvedAt.toISOString(),
    company: { name: company.name, address: company.address, phone: company.phone, email: company.email, tin: company.tin, tagline: company.tagline },
    client: { name: project.client?.name ?? project.name, contact: p.recipientName, email: p.recipientEmail },
    project: { code: project.code, name: project.name, location: project.location },
    sections: parseJson<ProposalSection[]>(p.sections, []),
    quotation: {
      number: q.number,
      currency: q.currency,
      lines: ctx.priced.map((l) => ({ sku: l.sku, name: l.itemName || l.description, specification: l.specification, quantity: l.quantity ?? 0, unit: l.unit, unitPrice: l.unitPrice ?? 0, linePrice: l.linePrice ?? 0 })),
      equipmentPrice: q.equipmentPrice,
      installationPrice: q.installationPrice,
      installationLabel: `Installation, cabling, configuration, testing and commissioning (${q.cameraCount} cameras)`,
      discountAmount: q.discountAmount,
      discountReason: q.discountReason,
      subtotal: q.subtotal,
      vatRate: q.vatRate,
      vatAmount: q.vatAmount,
      total: q.total,
      validUntil: q.validUntil,
      paymentTerms: q.paymentTerms,
      warrantyTerms: q.warrantyTerms,
    },
  };
}

/** Called from decideApproval (owner only). Approval freezes and archives the proposal. */
export async function onProposalDecision(approvalId: string, decision: "APPROVED" | "REJECTED" | "REVISION_REQUESTED", note: string, userId: string) {
  const appr = await db.query.approvals.findFirst({ where: eq(approvals.id, approvalId) });
  if (!appr) throw new Error("Approval not found");
  const p = await db.query.clientProposals.findFirst({ where: eq(clientProposals.id, appr.entityId) });
  if (!p || p.status !== "PENDING_APPROVAL") throw new Error("Proposal is no longer awaiting release");
  if (decision !== "APPROVED") {
    await db.update(clientProposals).set({ status: decision === "REJECTED" ? "REJECTED" : "REVISION_REQUESTED", decisionNote: note, approvalId: null, version: bump(p) }).where(eq(clientProposals.id, p.id));
    await logProjectActivity(p.projectId, "APPROVAL", `Owner ${decision === "REJECTED" ? "rejected" : "requested changes to"} proposal ${p.number}: ${note}`, { type: "USER", id: userId, label: "Owner" });
    await notify("IMPORTANT", `Proposal ${p.number} ${decision === "REJECTED" ? "rejected" : "needs changes"}`, note, `/proposals/${p.id}`, { roleKey: "ADMIN" });
    return;
  }
  const blockers = await proposalBlockers(p);
  if (blockers.length) throw new Error(`Cannot release: ${blockers.join(" ")}`);
  const approvedAt = new Date();
  const snapshot = await snapshotFor(p, approvedAt);
  const pdf = await renderProposalPdf(snapshot);
  const sha = createHash("sha256").update(pdf).digest("hex");
  let pdfKey = "";
  let archiveNote = "";
  if (r2Configured()) {
    try {
      const project = await db.query.projects.findFirst({ where: eq(projects.id, p.projectId) });
      pdfKey = buildObjectKey(["projects", project!.code, "proposals"], `${p.number}-r${p.revision}.pdf`);
      await putObject(pdfKey, pdf, "application/pdf", { sha256: sha, proposal: p.number });
    } catch (e) {
      pdfKey = "";
      archiveNote = `PDF archive upload failed: ${errorMessage(e)} – the database snapshot is the record; the PDF is regenerated identically from it.`;
    }
  } else archiveNote = "Cloudflare R2 is not configured – the database snapshot is the record; the PDF is regenerated identically from it.";
  await db
    .update(clientProposals)
    .set({ status: "APPROVED", approvedById: userId, approvedAt, decisionNote: note, archiveSnapshot: JSON.stringify(snapshot), pdfKey, pdfSha256: sha, pdfSize: pdf.length, archiveNote, shareToken: randomBytes(24).toString("base64url"), version: bump(p) })
    .where(eq(clientProposals.id, p.id));
  await logProjectActivity(p.projectId, "APPROVAL", `Owner approved release of proposal ${p.number}. Archived (SHA-256 ${sha.slice(0, 12)}…). Ready to send.`, { type: "USER", id: userId, label: "Owner" });
  await notify("IMPORTANT", `Proposal ${p.number} approved`, "Ready to send to the client.", `/proposals/${p.id}`, { roleKey: "ADMIN" });
}

/** PDF bytes of an approved proposal, regenerated from the frozen snapshot and verified against the archive hash. */
export async function approvedPdf(p: Proposal) {
  if (!p.archiveSnapshot) throw new ProposalError("This proposal has not been approved yet.");
  const pdf = await renderProposalPdf(JSON.parse(p.archiveSnapshot) as ProposalSnapshot);
  const sha = createHash("sha256").update(pdf).digest("hex");
  return { pdf, verified: sha === p.pdfSha256, sha };
}

/** Draft preview (not archived, watermark-free – clearly labelled as a draft in the UI). */
export async function draftPdf(p: Proposal) {
  return renderProposalPdf(await snapshotFor(p, new Date()));
}

export async function archiveDownloadUrl(p: Proposal) {
  if (!p.pdfKey || !r2Configured()) return null;
  const info = await objectInfo(p.pdfKey).catch(() => null);
  return info ? presignedDownloadUrl(p.pdfKey, 300, `${p.number}.pdf`) : null;
}

// ───────────────────────── Sending & response ─────────────────────────

function appUrl() {
  return (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
}
export const shareLink = (token: string) => `${appUrl()}/p/${token}`;

/** Sends the owner-approved proposal by email (PDF attached + private view link). Requires prior PROPOSAL_RELEASE. */
export async function sendToClient(user: PropUser, id: string) {
  if (!has(user, "proposals.manage") && !has(user, "communications.send")) throw new ProposalError("You cannot send proposals.", 403);
  const p = await db.query.clientProposals.findFirst({ where: eq(clientProposals.id, id) });
  if (!p) throw new ProposalError("Proposal not found", 404);
  if (!["APPROVED", "SENT"].includes(p.status) || !p.approvedAt) throw new ProposalError("Only a proposal released by the owner can be sent.");
  const snapshot = JSON.parse(p.archiveSnapshot) as ProposalSnapshot;
  const to = snapshot.client.email;
  const { isOptedOut } = await import("@/lib/comms/optout");
  if (await isOptedOut("EMAIL", to)) throw new ProposalError(`${to} has opted out of email.`);
  if (!emailStatus().configured) throw new ProposalError(`Email is not configured (${emailStatus().detail}).`);
  const { pdf, verified } = await approvedPdf(p);
  if (!verified) throw new ProposalError("The regenerated PDF does not match the archived fingerprint – not sent. Contact the administrator.");
  const project = await db.query.projects.findFirst({ where: eq(projects.id, p.projectId) });
  const link = shareLink(p.shareToken!);
  const subject = `${snapshot.title} (${p.number})`;
  const text = `${p.coverMessage}\n\nView online: ${link}`;
  let externalId = "";
  try {
    externalId = await sendEmail(to, subject, text, undefined, undefined, [{ name: `${p.number}.pdf`, content: pdf, contentType: "application/pdf" }]);
  } catch (e) {
    await db.insert(messages).values({ leadId: project?.leadId ?? null, channel: "EMAIL", direction: "OUTBOUND", status: "FAILED", toAddress: to, subject, body: text, purpose: "PROPOSAL", agentKey: AGENT_KEYS.PROPOSAL, proposalId: p.id, error: errorMessage(e) });
    throw new ProposalError(`Email failed: ${errorMessage(e)}`);
  }
  await db.insert(messages).values({ leadId: project?.leadId ?? null, channel: "EMAIL", direction: "OUTBOUND", status: "SENT", toAddress: to, subject, body: text, purpose: "PROPOSAL", agentKey: AGENT_KEYS.PROPOSAL, proposalId: p.id, externalId, sentAt: new Date() });
  await db.update(clientProposals).set({ status: "SENT", sentAt: new Date(), sentById: user.id, sentTo: to }).where(eq(clientProposals.id, p.id));
  await logProjectActivity(p.projectId, "COMMUNICATION", `Proposal ${p.number} sent to ${to} by ${user.name} (owner-approved release).`, { type: "USER", id: user.id, label: user.name });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "proposal.send", entityType: "client_proposal", entityId: p.id, projectId: p.projectId, detail: { to, sha256: p.pdfSha256 } });
}

/** Staff records the client's answer. Acceptance parks the project for AUTHORIZE PROJECT. */
export async function recordClientResponse(user: PropUser, id: string, accepted: boolean, note: string) {
  if (!has(user, "proposals.manage") && !has(user, "communications.send")) throw new ProposalError("You cannot record client responses.", 403);
  const p = await db.query.clientProposals.findFirst({ where: eq(clientProposals.id, id) });
  if (!p || p.status !== "SENT") throw new ProposalError("Only a sent proposal can record the client's response.");
  if (!note.trim()) throw new ProposalError("Note how the client responded (e.g. email of 3 Dec, signed copy).");
  await db.update(clientProposals).set({ status: accepted ? "ACCEPTED" : "DECLINED", clientResponse: note.trim(), respondedAt: new Date() }).where(eq(clientProposals.id, p.id));
  const project = (await db.query.projects.findFirst({ where: eq(projects.id, p.projectId) }))!;
  await logProjectActivity(p.projectId, "COMMUNICATION", `Client ${accepted ? "ACCEPTED" : "declined"} proposal ${p.number}: ${note.trim()}`, { type: "USER", id: user.id, label: user.name });
  if (accepted) {
    const q = await db.query.quotations.findFirst({ where: eq(quotations.id, p.quotationId) });
    await db.update(projects).set({ contractValue: q?.subtotal ?? null }).where(eq(projects.id, project.id));
    await changeProjectStatus(project.id, "AWAITING_AUTHORIZATION", { type: "USER", id: user.id, label: user.name, system: true }, `client accepted ${p.number}`);
    await createApproval({
      type: "PROJECT_ACTIVATION",
      title: `AUTHORIZE PROJECT: ${project.code} – ${project.name}${q ? ` – ${money(q.total, q.currency)}` : ""}`,
      summary: `Client accepted proposal ${p.number}. Use AUTHORIZE PROJECT on the project page to start execution.`,
      payload: { proposalId: p.id, proposal: p.number, quotation: q?.number, total: q?.total },
      entityType: "project",
      entityId: project.id,
      projectId: project.id,
      amount: q?.total ?? null,
      requestedBy: user.name,
    });
    await notify("URGENT", `Client accepted ${p.number}`, `${project.code} – ${project.name} is awaiting AUTHORIZE PROJECT.`, `/projects/${project.id}`, { roleKey: "OWNER" });
  } else {
    await notify("IMPORTANT", `Client declined ${p.number}`, note.trim(), `/proposals/${p.id}`, { roleKey: "OWNER" });
  }
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: accepted ? "proposal.accepted" : "proposal.declined", entityType: "client_proposal", entityId: p.id, projectId: p.projectId, detail: { note } });
}

/** AUTHORIZE PROJECT for the project-based workflow (owner only). Starts execution. */
export async function authorizeProjectExecution(owner: Pick<SessionUser, "id" | "name" | "email" | "permissions">, projectId: string, input: { startDate: string; durationDays: number }) {
  if (!owner.permissions.includes("approvals.decide_financial")) throw new ProposalError("Only the owner can authorize projects.", 403);
  const project = await db.query.projects.findFirst({ where: eq(projects.id, projectId) });
  if (!project) throw new ProposalError("Project not found", 404);
  if (project.executionAuthorizedAt) throw new ProposalError(`Project ${project.code} is already authorized.`);
  if (project.status !== "AWAITING_AUTHORIZATION") throw new ProposalError("The project is not awaiting authorization.");
  const accepted = await db.query.clientProposals.findFirst({ where: and(eq(clientProposals.projectId, projectId), eq(clientProposals.status, "ACCEPTED")), orderBy: desc(clientProposals.respondedAt) });
  if (!accepted) throw new ProposalError("No client-accepted proposal for this project.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate)) throw new ProposalError("Choose the planned start date.");
  if (!Number.isInteger(input.durationDays) || input.durationDays < 1 || input.durationDays > 365) throw new ProposalError("Duration must be 1–365 days.");
  const start = new Date(`${input.startDate}T08:00:00+08:00`);
  const end = new Date(start.getTime() + input.durationDays * 86400000);
  const now = new Date();
  await db.update(projects).set({ startDate: start, targetEndDate: end, executionAuthorizedBy: owner.email, executionAuthorizedAt: now }).where(eq(projects.id, projectId));
  await changeProjectStatus(projectId, "IN_PROGRESS", { type: "USER", id: owner.id, label: owner.email, system: true }, "AUTHORIZE PROJECT executed by the owner");
  await db
    .update(approvals)
    .set({ status: "APPROVED", decidedById: owner.id, decidedAt: now, decisionNote: "AUTHORIZE PROJECT" })
    .where(and(eq(approvals.type, "PROJECT_ACTIVATION"), eq(approvals.entityType, "project"), eq(approvals.entityId, projectId), inArray(approvals.status, ["PENDING", "REVISION_REQUESTED"])));
  const { createExecutionTasks } = await import("@/lib/sales/deals");
  await createExecutionTasks(projectId, start, input.durationDays);
  await logProjectActivity(projectId, "APPROVAL", `AUTHORIZE PROJECT executed by ${owner.email}: execution starts ${input.startDate} (${input.durationDays} days). Installation tasks created.`, { type: "USER", id: owner.id, label: owner.email });
  await notify("IMPORTANT", "Project activated", `${project.code} – ${project.name}`, `/projects/${projectId}`);
  await audit({ actorType: "USER", actorId: owner.id, actorLabel: owner.email, action: "project.authorize", entityType: "project", entityId: projectId, projectId, detail: input });
}

/** Owner declines / asks for changes on a project-based PROJECT_ACTIVATION approval. */
export async function onProjectActivationDecision(approvalId: string, decision: "REJECTED" | "REVISION_REQUESTED", note: string, userId: string) {
  const appr = await db.query.approvals.findFirst({ where: eq(approvals.id, approvalId) });
  if (!appr) throw new Error("Approval not found");
  if (decision === "REJECTED") {
    const project = await db.query.projects.findFirst({ where: eq(projects.id, appr.entityId) });
    if (project?.status === "AWAITING_AUTHORIZATION") await changeProjectStatus(project.id, "ON_HOLD", { type: "USER", id: userId, label: "owner", system: true }, `Project activation declined${note ? `: ${note}` : ""}`);
  }
  await logProjectActivity(appr.entityId, "APPROVAL", `Owner ${decision === "REJECTED" ? "declined" : "asked for changes before"} project activation: ${note}`, { type: "USER", id: userId, label: "Owner" });
}

// ───────────────────────── Reading ─────────────────────────

export async function listProposals(f: { status?: string } = {}) {
  return db.query.clientProposals.findMany({
    where: f.status ? eq(clientProposals.status, f.status) : inArray(clientProposals.status, ["DRAFT", "PENDING_APPROVAL", "REVISION_REQUESTED", "APPROVED", "SENT", "ACCEPTED", "DECLINED", "REJECTED"]),
    orderBy: desc(clientProposals.createdAt),
    limit: 300,
    with: { project: { with: { client: true } }, quotation: true },
  });
}

export async function getProposal(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const p = await db.query.clientProposals.findFirst({ where: eq(clientProposals.id, id), with: { project: { with: { client: true } }, quotation: true, approvedBy: true, template: true } });
  if (!p) return null;
  const contacts = p.project.clientId ? await db.query.clientContacts.findMany({ where: and(eq(clientContacts.clientId, p.project.clientId), isNull(clientContacts.deletedAt)) }) : [];
  return { p, sections: parseJson<ProposalSection[]>(p.sections, []), contacts, blockers: EDITABLE.includes(p.status) ? await proposalBlockers(p) : [], editable: EDITABLE.includes(p.status) };
}

export async function proposalByToken(token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const p = await db.query.clientProposals.findFirst({ where: eq(clientProposals.shareToken, token) });
  if (!p || !["SENT", "ACCEPTED", "DECLINED"].includes(p.status)) return null;
  if (!p.viewedAt) await db.update(clientProposals).set({ viewedAt: new Date() }).where(eq(clientProposals.id, p.id));
  return p;
}

export async function proposalsForProject(projectId: string) {
  return db.query.clientProposals.findMany({ where: eq(clientProposals.projectId, projectId), orderBy: desc(clientProposals.createdAt) });
}

export async function approvedQuotationsWithoutProposal() {
  const approved = await db.query.quotations.findMany({ where: eq(quotations.status, "APPROVED"), with: { project: true } });
  const props = await db.select({ q: clientProposals.quotationId }).from(clientProposals).where(inArray(clientProposals.status, [...OPEN, "SENT", "ACCEPTED", "DECLINED"]));
  const used = new Set(props.map((x) => x.q));
  return approved.filter((q) => !used.has(q.id));
}

