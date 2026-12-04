"use server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { clients, clientContacts, followUps, leads, messages } from "@/db/schema";
import { requireAdmin, requireOwner, requirePermission, requireUser } from "@/lib/auth";
import { CHANNELS, LEAD_SOURCES, CONTACT_PERMISSIONS, type StageKey } from "@/lib/constants";
import { recordOptOut } from "@/lib/comms/optout";
import { queueOutbound } from "@/lib/comms/outbound";
import type { Channel } from "@/lib/comms/transports";
import { addActivity } from "@/lib/log";
import { recordInbound } from "@/lib/sales/conversations";
import { markWon, submitDealForApproval } from "@/lib/sales/deals";
import { scheduleActivity } from "@/lib/sales/followups";
import { archiveLead, changeStage, createLead, recomputeScore, restoreLead } from "@/lib/sales/leads";
import { sendIntroduction } from "@/lib/sales/outreach";
import { generateProposal, recordCustomerResponse, requestProposalSend, updateCommercials } from "@/lib/sales/proposals";
import { qualifyLead } from "@/lib/sales/qualification";
import { RequirementsSchema, summarizeRequirements } from "@/lib/sales/requirements";
import { generateProspectingPlan, researchLead } from "@/lib/sales/research";
import { normalizeEmail, normalizePhone } from "@/lib/util";
import { backTo, bool, num, run, str } from "./helpers";

const VALID_SOURCES = LEAD_SOURCES.map((s) => s.key as string);
const VALID_PERMS = CONTACT_PERMISSIONS.map((p) => p.key as string);

function validateBasis(source: string, permission: string, evidence: string) {
  if (!VALID_SOURCES.includes(source)) throw new Error("Choose a valid lead source");
  if (!VALID_PERMS.includes(permission)) throw new Error("Choose a contact permission basis");
  if (permission !== "NONE" && permission !== "INBOUND" && evidence.length < 5)
    throw new Error("Record how permission was obtained (e.g. 'Referred by Juan Cruz on 2 Dec, prospect agreed to be contacted')");
}

export async function createLeadAction(fd: FormData) {
  const user = await requireUser();
  let leadId = "";
  await run("/sales/leads/new", async () => {
    const source = str(fd, "source");
    const permission = str(fd, "contactPermission");
    const evidence = str(fd, "permissionEvidence");
    validateBasis(source, permission, evidence);
    if (!str(fd, "contactName") && !str(fd, "companyName")) throw new Error("Enter a contact or company name");
    const { lead, duplicate } = await createLead({
      title: str(fd, "title"),
      companyName: str(fd, "companyName"),
      industry: str(fd, "industry"),
      website: str(fd, "website"),
      address: str(fd, "address"),
      city: str(fd, "city"),
      contactName: str(fd, "contactName"),
      position: str(fd, "position"),
      email: str(fd, "email"),
      phone: str(fd, "phone"),
      source,
      sourceDetail: str(fd, "sourceDetail"),
      contactPermission: permission,
      permissionEvidence: evidence,
      requirementsNote: str(fd, "requirementsNote"),
      estimatedValue: num(fd, "estimatedValue"),
      createdBy: { userId: user.id },
    });
    leadId = lead.id;
    return duplicate ? "This contact already has an open lead – opened it instead" : "Lead created";
  }, () => `/sales/leads/${leadId}`);
}

/** CSV import: name,company,email,phone,position,industry,city,website,notes */
export async function importLeadsAction(fd: FormData) {
  const user = await requireUser();
  await run("/sales/leads/import", async () => {
    const source = str(fd, "source");
    const permission = str(fd, "contactPermission");
    const evidence = str(fd, "permissionEvidence");
    validateBasis(source, permission, evidence);
    if (!bool(fd, "attest")) throw new Error("Confirm that the data comes from a permitted source");
    if (!["DIRECTORY", "AUTHORIZED_RESEARCH", "REFERRAL", "MANUAL"].includes(source)) throw new Error("Imports are allowed only from directories, authorized research sources, referrals, or manual lists");
    const lines = str(fd, "csv").split(/\r?\n/).filter((l) => l.trim());
    if (lines.length === 0) throw new Error("Paste at least one row");
    const header = lines[0].toLowerCase().includes("name") ? lines.shift()!.toLowerCase().split(",").map((h) => h.trim()) : ["name", "company", "email", "phone", "position", "industry", "city", "website", "notes"];
    let created = 0;
    let dupes = 0;
    for (const line of lines) {
      const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g)?.map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"').trim()) ?? [];
      const get = (k: string) => cells[header.indexOf(k)] ?? "";
      if (!get("name") && !get("company")) continue;
      const res = await createLead({
        contactName: get("name"),
        companyName: get("company"),
        email: get("email"),
        phone: get("phone"),
        position: get("position"),
        industry: get("industry"),
        city: get("city"),
        website: get("website"),
        requirementsNote: get("notes"),
        source,
        sourceDetail: str(fd, "sourceDetail"),
        contactPermission: permission,
        permissionEvidence: evidence,
        createdBy: { userId: user.id },
      });
      if (res.duplicate) dupes++;
      else created++;
    }
    return `${created} lead(s) imported, ${dupes} duplicate(s) skipped`;
  });
}

export async function updateLeadAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const lead = await db.query.leads.findFirst({ where: eq(leads.id, id) });
    if (!lead) throw new Error("Lead not found");
    const permission = str(fd, "contactPermission");
    if (!VALID_PERMS.includes(permission)) throw new Error("Invalid permission basis");
    await db
      .update(leads)
      .set({
        title: str(fd, "title") || lead.title,
        priority: str(fd, "priority") || lead.priority,
        estimatedValue: num(fd, "estimatedValue"),
        contactPermission: permission,
        permissionEvidence: str(fd, "permissionEvidence"),
        sourceDetail: str(fd, "sourceDetail"),
      })
      .where(eq(leads.id, id));
    if (lead.contactId) {
      await db
        .update(clientContacts)
        .set({ fullName: str(fd, "contactName") || "Unknown", position: str(fd, "position"), email: normalizeEmail(str(fd, "email")), phone: normalizePhone(str(fd, "phone")) })
        .where(eq(clientContacts.id, lead.contactId));
    }
    if (lead.clientId) {
      await db
        .update(clients)
        .set({ name: str(fd, "companyName") || "—", industry: str(fd, "industry"), website: str(fd, "website"), address: str(fd, "address"), city: str(fd, "city") })
        .where(eq(clients.id, lead.clientId));
    } else if (str(fd, "companyName")) {
      const [co] = await db.insert(clients).values({ name: str(fd, "companyName"), industry: str(fd, "industry"), website: str(fd, "website"), address: str(fd, "address"), city: str(fd, "city") }).returning();
      await db.update(leads).set({ clientId: co.id }).where(eq(leads.id, id));
      if (lead.contactId) await db.update(clientContacts).set({ clientId: co.id }).where(eq(clientContacts.id, lead.contactId));
    }
    await addActivity(id, "NOTE", "Lead details updated", { userId: user.id });
    return "Lead updated";
  });
}

export async function changeStageAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(backTo(fd, `/sales/leads/${id}`), async () => {
    await changeStage(id, str(fd, "stage") as StageKey, { userId: user.id }, str(fd, "note") || undefined);
    return "Stage updated";
  });
}

/** Used by the Kanban board (no redirect). */
export async function moveLeadStage(leadId: string, stage: string) {
  const user = await requireUser();
  try {
    await changeStage(leadId, stage as StageKey, { userId: user.id });
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function saveRequirementsAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const areas = str(fd, "areas")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [name, cams, env, ...notes] = l.split("|").map((x) => x.trim());
        return { name, cameras: cams ? Number(cams) || null : null, environment: (["indoor", "outdoor", "mixed"].includes(env) ? env : "unknown") as "indoor" | "outdoor" | "mixed" | "unknown", notes: notes.join(" | ") };
      });
    const tri = (k: string) => (str(fd, k) === "yes" ? true : str(fd, k) === "no" ? false : null);
    const req = RequirementsSchema.parse({
      propertyType: str(fd, "propertyType"),
      siteAddress: str(fd, "siteAddress"),
      areas,
      approxCameraCount: num(fd, "approxCameraCount"),
      recordingDays: num(fd, "recordingDays"),
      resolution: str(fd, "resolution"),
      remoteViewing: tri("remoteViewing"),
      nightVision: tri("nightVision"),
      audio: tri("audio"),
      existingCabling: str(fd, "existingCabling"),
      approxCableMeters: num(fd, "approxCableMeters"),
      budgetRange: str(fd, "budgetRange"),
      timeline: str(fd, "timeline"),
      notes: str(fd, "notes"),
    });
    await db.update(leads).set({ requirements: JSON.stringify(req), requirementsSummary: summarizeRequirements(req) }).where(eq(leads.id, id));
    await addActivity(id, "NOTE", "CCTV requirements updated", { userId: user.id });
    return "Requirements saved";
  });
}

export async function addNoteAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const type = ["NOTE", "CALL", "MEETING"].includes(str(fd, "type")) ? str(fd, "type") : "NOTE";
    if (!str(fd, "content")) throw new Error("Write a note");
    await addActivity(id, type, str(fd, "content"), { userId: user.id });
    return "Note added";
  });
}

export async function researchLeadAction(fd: FormData) {
  await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    await researchLead(id);
    return "Research completed";
  });
}

export async function qualifyLeadAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const q = await qualifyLead(id, { userId: user.id });
    return `Qualification: ${q.recommendation.replaceAll("_", " ")}`;
  });
}

export async function introductionAction(fd: FormData) {
  await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const res = await sendIntroduction(id);
    if (res.status === "BLOCKED" || res.status === "FAILED") throw new Error(`Introduction ${res.status.toLowerCase()}: ${res.reason}`);
    return res.status === "PENDING_APPROVAL" ? "Introduction drafted – awaiting approval" : `Introduction ${res.status.toLowerCase().replace("_", " ")}`;
  });
}

export async function sendMessageAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const channel = str(fd, "channel") as Channel;
    if (!CHANNELS.includes(channel)) throw new Error("Choose a channel");
    if (!str(fd, "body")) throw new Error("Write a message");
    const res = await queueOutbound({ leadId: id, channel, subject: str(fd, "subject"), body: str(fd, "body"), purpose: "GENERAL", userId: user.id });
    if (res.status !== "SENT") throw new Error(`Not sent – ${"reason" in res ? res.reason : res.status}`);
    return "Message sent";
  });
}

/** Log a customer response received outside integrated channels (e.g. personal email, phone call). */
export async function logInboundAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const lead = await db.query.leads.findFirst({ where: eq(leads.id, id), with: { contact: true } });
    if (!lead?.contact) throw new Error("Lead has no contact");
    const body = str(fd, "body");
    if (!body) throw new Error("Paste the customer's response");
    const channel = str(fd, "channel") === "PHONE_LOG" ? "PHONE_LOG" : "EMAIL";
    if (channel === "EMAIL" && lead.contact.email) {
      await recordInbound({ channel: "EMAIL", from: lead.contact.email, body, subject: str(fd, "subject") });
    } else {
      await db.insert(messages).values({ leadId: id, channel, direction: "INBOUND", status: "RECEIVED", body, fromAddress: lead.contact.phone || lead.contact.email });
      await db.update(leads).set({ lastInboundAt: new Date() }).where(eq(leads.id, id));
      const { onCustomerReply } = await import("@/lib/sales/followups");
      await onCustomerReply(id);
    }
    await addActivity(id, "COMMUNICATION", `Customer response logged by staff (${channel})`, { userId: user.id });
    return "Response logged – it will be analyzed by the qualification agent";
  });
}

export async function optOutAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const lead = await db.query.leads.findFirst({ where: eq(leads.id, id), with: { contact: true } });
    if (!lead) throw new Error("Lead not found");
    const c = lead.contact;
    for (const [ch, addr] of [["EMAIL", c?.email], ["SMS", c?.phone], ["MESSENGER", c?.messengerPsid], ["WEBSITE_CHAT", c?.webChatSession]] as const) {
      if (addr) await recordOptOut({ channel: ch, address: addr, source: "MANUAL", reason: str(fd, "reason") || `Recorded by ${user.email}`, leadId: id });
    }
    await db.update(leads).set({ doNotContact: true }).where(eq(leads.id, id));
    return "Lead marked do-not-contact on all channels";
  });
}

export async function scheduleActivityAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const due = new Date(str(fd, "dueAt"));
    if (Number.isNaN(due.getTime())) throw new Error("Choose a date and time");
    await scheduleActivity(id, due, str(fd, "note"), user.email);
    return "Activity scheduled";
  });
}

export async function cancelFollowUpAction(fd: FormData) {
  await requireUser();
  const id = str(fd, "followUpId");
  await run(backTo(fd, "/sales/follow-ups"), async () => {
    await db.update(followUps).set({ status: "CANCELLED", outcome: "Cancelled by staff" }).where(and(eq(followUps.id, id), eq(followUps.status, "PENDING")));
    return "Follow-up cancelled";
  });
}

/** Phase 7: lead-based quotes are retired – proposals are built from approved project quotations. */
const LEGACY_RETIRED = "Legacy sales quotes are retired. Create the project, complete the inspection and technical validation, then use Quotations and Proposals.";

export async function generateProposalAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  let proposalId = "";
  await run(`/sales/leads/${id}`, async () => {
    void generateProposal; void user; void proposalId;
    throw new Error(LEGACY_RETIRED);
  });
}

export async function updateCommercialsAction(fd: FormData) {
  await requireOwner();
  const id = str(fd, "proposalId");
  await run(`/sales/proposals/${id}`, async () => {
    await updateCommercials(id, { discount: num(fd, "discount") ?? 0, paymentTerms: str(fd, "paymentTerms"), warrantyTerms: str(fd, "warrantyTerms") });
    return "Commercial terms updated and repriced";
  });
}

export async function requestSendAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "proposalId");
  await run(`/sales/proposals/${id}`, async () => {
    void requestProposalSend; void user;
    throw new Error(LEGACY_RETIRED);
  });
}

export async function customerResponseAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "proposalId");
  await run(`/sales/proposals/${id}`, async () => {
    await recordCustomerResponse(id, str(fd, "response") === "accepted", str(fd, "note"), user.id);
    return "Customer response recorded";
  });
}

export async function submitDealAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    await submitDealForApproval(id, str(fd, "proposalId"), { paymentTerms: str(fd, "paymentTerms"), warrantyTerms: str(fd, "warrantyTerms"), proposedTimeline: str(fd, "proposedTimeline"), otherTerms: str(fd, "otherTerms") }, { userId: user.id });
    return "Deal submitted for owner approval";
  });
}

export async function markWonAction(fd: FormData) {
  const user = await requireOwner();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    await markWon(id, user);
    return "Deal marked as won";
  });
}

export async function recomputeScoreAction(fd: FormData) {
  await requireUser();
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    const r = await recomputeScore(id);
    return `Score ${r?.score ?? 0}`;
  });
}

export async function prospectingPlanAction() {
  await requireAdmin();
  await run("/sales", async () => {
    await generateProspectingPlan();
    return "Prospecting plan generated";
  });
}

export async function archiveLeadAction(fd: FormData) {
  const user = await requirePermission("leads.manage");
  const id = str(fd, "leadId");
  await run(`/sales/leads/${id}`, async () => {
    if (str(fd, "op") === "restore") {
      await restoreLead(id, { userId: user.id, email: user.email });
      return "Lead restored";
    }
    await archiveLead(id, { userId: user.id, email: user.email }, str(fd, "reason"));
    return "Lead archived";
  });
}
