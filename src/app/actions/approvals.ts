"use server";
import { decideApproval, type Decision } from "@/lib/approval-actions";
import { requireUser } from "@/lib/auth";
import { authorizeProject, updateHandoff } from "@/lib/sales/deals";
import { backTo, num, run, str } from "./helpers";

export async function decideApprovalAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "approvalId");
  await run(backTo(fd, `/approvals/${id}`), async () => {
    const decision = str(fd, "decision") as Decision;
    if (!["APPROVED", "REJECTED", "REVISION_REQUESTED"].includes(decision)) throw new Error("Invalid decision");
    await decideApproval(id, decision, user, str(fd, "note"), fd.has("body") ? { body: str(fd, "body"), subject: str(fd, "subject") } : undefined);
    return `Decision recorded: ${decision.replace("_", " ").toLowerCase()}`;
  });
}

/** The explicit AUTHORIZE PROJECT action (owner only, typed confirmation). */
export async function authorizeProjectAction(fd: FormData) {
  const user = await requireUser();
  const handoffId = str(fd, "handoffId");
  let projectId = "";
  await run(
    `/sales/handoffs/${handoffId}`,
    async () => {
      if (!user.permissions.includes("approvals.decide_financial")) throw new Error("Only the owner can authorize projects");
      if (str(fd, "confirm") !== "AUTHORIZE PROJECT") throw new Error('Type "AUTHORIZE PROJECT" to confirm');
      const project = await authorizeProject(handoffId, user);
      projectId = project.id;
    },
    () => `/cctv/projects/${projectId}?ok=Project%20authorized%20and%20activated`,
  );
}

export async function updateHandoffAction(fd: FormData) {
  await requireUser();
  const id = str(fd, "handoffId");
  await run(`/sales/handoffs/${id}`, async () => {
    const start = str(fd, "plannedStartDate");
    await updateHandoff(id, {
      approvedScope: str(fd, "approvedScope"),
      installationRequirements: str(fd, "installationRequirements"),
      customerCommitments: str(fd, "customerCommitments"),
      plannedStartDate: start ? new Date(start) : null,
      durationDays: Math.max(1, num(fd, "durationDays") ?? 1),
    });
    return "Handoff updated";
  });
}
