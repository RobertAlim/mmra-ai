"use server";
import { requirePermission } from "@/lib/auth";
import {
  addLine,
  confirmAllMatches,
  generateQuotation,
  newRevision,
  removeAddedLine,
  reprice,
  setDiscount,
  submitForApproval,
  updateLine,
  updateTerms,
  withdrawSubmission,
} from "@/lib/quotations/service";
import { backTo, num, run, str } from "./helpers";

const back = (fd: FormData) => `/quotations/${str(fd, "quotationId")}`;
const ver = (fd: FormData) => (str(fd, "version") ? Number(str(fd, "version")) : undefined);

export async function generateQuotationAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  let id = "";
  await run(
    backTo(fd, "/quotations"),
    async () => {
      id = (await generateQuotation(str(fd, "reportId"), { user })).id;
    },
    () => `/quotations/${id}?ok=${encodeURIComponent("Draft quotation prepared")}`,
  );
}

export async function lineAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  await run(back(fd), async () => {
    const op = str(fd, "op");
    const lineId = str(fd, "lineId");
    const id = str(fd, "quotationId");
    if (op === "map") await updateLine(user, id, lineId, { productId: str(fd, "productId") || null }, ver(fd));
    else if (op === "confirm") await updateLine(user, id, lineId, { confirm: true }, ver(fd));
    else if (op === "qty") await updateLine(user, id, lineId, { quantity: num(fd, "quantity"), overrideReason: str(fd, "reason") }, ver(fd));
    else if (op === "exclude") await updateLine(user, id, lineId, { exclude: str(fd, "reason") }, ver(fd));
    else if (op === "include") await updateLine(user, id, lineId, { include: true }, ver(fd));
    else if (op === "remove") await removeAddedLine(user, id, lineId);
    else throw new Error("Unknown action");
    return "Line updated";
  });
}

export async function confirmAllAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  await run(back(fd), async () => {
    await confirmAllMatches(user, str(fd, "quotationId"), ver(fd));
    return "Suggested matches confirmed";
  });
}

export async function addLineAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  await run(back(fd), async () => {
    await addLine(user, str(fd, "quotationId"), { productId: str(fd, "productId"), quantity: num(fd, "quantity") ?? 0, note: str(fd, "note") }, ver(fd));
    return "Line added";
  });
}

export async function termsAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  await run(back(fd), async () => {
    await updateTerms(user, str(fd, "quotationId"), { paymentTerms: str(fd, "paymentTerms"), warrantyTerms: str(fd, "warrantyTerms"), validityDays: num(fd, "validityDays") ?? 30, notes: str(fd, "notes") });
    return "Terms saved";
  });
}

export async function repriceAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  await run(back(fd), async () => {
    await reprice(user, str(fd, "quotationId"));
    return "Re-priced with current prices";
  });
}

export async function discountAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  await run(back(fd), async () => {
    const r = await setDiscount(user, str(fd, "quotationId"), { type: str(fd, "type"), value: num(fd, "value") ?? 0, reason: str(fd, "reason") });
    return r.applied ? "Discount applied" : "Discount request sent to the owner for approval";
  });
}

export async function submitQuotationAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  await run(back(fd), async () => {
    await submitForApproval(user, str(fd, "quotationId"), ver(fd));
    return "Submitted for owner approval";
  });
}

export async function withdrawQuotationAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  await run(back(fd), async () => {
    await withdrawSubmission(user, str(fd, "quotationId"));
    return "Submission withdrawn – the quotation is a draft again";
  });
}

export async function newRevisionAction(fd: FormData) {
  const user = await requirePermission("quotations.manage");
  let id = "";
  await run(
    back(fd),
    async () => {
      id = (await newRevision(user, str(fd, "quotationId"))).id;
    },
    () => `/quotations/${id}?ok=${encodeURIComponent("New revision prepared")}`,
  );
}
