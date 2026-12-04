"use server";
import { requirePermission, requireUser } from "@/lib/auth";
import {
  authorizeProjectExecution,
  generateProposal,
  recordClientResponse,
  redraftSection,
  saveTemplate,
  sendToClient,
  submitForRelease,
  updateRecipient,
  updateSection,
  withdrawRelease,
} from "@/lib/proposals/service";
import { backTo, num, run, str } from "./helpers";

const back = (fd: FormData) => `/proposals/${str(fd, "proposalId")}`;
const ver = (fd: FormData) => (str(fd, "version") ? Number(str(fd, "version")) : undefined);

export async function generateProposalFromQuotationAction(fd: FormData) {
  const user = await requirePermission("proposals.manage");
  let id = "";
  await run(
    backTo(fd, "/proposals"),
    async () => {
      id = (await generateProposal(str(fd, "quotationId"), { user }, str(fd, "templateId") || undefined)).id;
    },
    () => `/proposals/${id}?ok=${encodeURIComponent("Draft proposal prepared")}`,
  );
}

export async function saveSectionAction(fd: FormData) {
  const user = await requirePermission("proposals.manage");
  await run(back(fd), async () => {
    await updateSection(user, str(fd, "proposalId"), str(fd, "key"), { title: str(fd, "title"), body: String(fd.get("body") ?? "") }, ver(fd));
    return "Section saved";
  });
}

export async function redraftSectionAction(fd: FormData) {
  const user = await requirePermission("proposals.manage");
  await run(back(fd), async () => {
    await redraftSection(user, str(fd, "proposalId"), str(fd, "key"));
    return "Section redrafted by the Proposal Agent – review it";
  });
}

export async function recipientAction(fd: FormData) {
  const user = await requirePermission("proposals.manage");
  await run(back(fd), async () => {
    await updateRecipient(user, str(fd, "proposalId"), { contactId: str(fd, "contactId") || null, name: str(fd, "recipientName"), email: str(fd, "recipientEmail"), coverMessage: String(fd.get("coverMessage") ?? "") });
    return "Recipient and cover email saved";
  });
}

export async function submitProposalAction(fd: FormData) {
  const user = await requirePermission("proposals.manage");
  await run(back(fd), async () => {
    await submitForRelease(user, str(fd, "proposalId"), ver(fd));
    return "Submitted for the owner's final release approval";
  });
}

export async function withdrawProposalAction(fd: FormData) {
  const user = await requirePermission("proposals.manage");
  await run(back(fd), async () => {
    await withdrawRelease(user, str(fd, "proposalId"));
    return "Submission withdrawn";
  });
}

export async function sendProposalAction(fd: FormData) {
  const user = await requireUser();
  await run(back(fd), async () => {
    await sendToClient(user, str(fd, "proposalId"));
    return "Proposal emailed to the client";
  });
}

export async function clientResponseAction(fd: FormData) {
  const user = await requireUser();
  await run(back(fd), async () => {
    const accepted = str(fd, "response") === "accepted";
    await recordClientResponse(user, str(fd, "proposalId"), accepted, str(fd, "note"));
    return accepted ? "Acceptance recorded – the project now awaits AUTHORIZE PROJECT" : "Decline recorded";
  });
}

export async function authorizeProjectExecutionAction(fd: FormData) {
  const user = await requirePermission("approvals.decide_financial");
  const projectId = str(fd, "projectId");
  await run(`/projects/${projectId}`, async () => {
    await authorizeProjectExecution(user, projectId, { startDate: str(fd, "startDate"), durationDays: num(fd, "durationDays") ?? 0 });
    return "Project authorized – execution started";
  });
}

export async function saveTemplateAction(fd: FormData) {
  const user = await requirePermission("proposals.manage");
  const id = str(fd, "templateId") || null;
  let saved = "";
  await run(
    id ? `/proposals/templates/${id}` : "/proposals/templates",
    async () => {
      let sections: unknown;
      try {
        sections = JSON.parse(str(fd, "sections"));
      } catch {
        throw new Error("Invalid template data");
      }
      saved = await saveTemplate(user, id, { name: str(fd, "name"), description: str(fd, "description"), sections, isDefault: str(fd, "isDefault") === "on", active: str(fd, "active") === "on" });
      return "Template saved";
    },
    () => `/proposals/templates/${saved}?ok=${encodeURIComponent("Template saved")}`,
  );
}
