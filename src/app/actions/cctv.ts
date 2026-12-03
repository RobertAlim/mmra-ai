"use server";
/** Kept for compatibility: markup rules now live in Pricing → Markup rules (src/app/actions/pricing.ts). */
import { requirePermission } from "@/lib/auth";
import { setMarkup } from "@/lib/pricing/service";
import { num, run, str } from "./helpers";

export async function saveRuleAction(fd: FormData) {
  const user = await requirePermission("pricing.manage");
  await run("/pricing/markups", async () => {
    const markup = num(fd, "markupPct");
    if (!str(fd, "category") || markup === null) throw new Error("Category and markup are required");
    await setMarkup(user, str(fd, "category"), markup);
    return `Markup for ${str(fd, "category")} set to ${markup}%`;
  });
}
