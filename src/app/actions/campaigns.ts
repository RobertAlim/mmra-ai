"use server";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { db } from "@/db";
import { campaigns } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { CampaignContent, generateCampaignContent, requestCampaignLaunch } from "@/lib/sales/campaigns";
import { num, run, str } from "./helpers";

export async function createCampaignAction(fd: FormData) {
  await requireUser();
  let id = "";
  await run(
    "/sales/campaigns",
    async () => {
      if (!str(fd, "name")) throw new Error("Name the campaign");
      const channel = str(fd, "channel");
      if (!["EMAIL", "FACEBOOK_POST", "WEBSITE", "SMS", "OTHER"].includes(channel)) throw new Error("Choose a channel");
      const [c] = await db
        .insert(campaigns)
        .values({
          code: randomBytes(4).toString("hex").toUpperCase(),
          name: str(fd, "name"),
          objective: str(fd, "objective"),
          channel,
          audience: str(fd, "audience"),
          budget: num(fd, "budget"),
          startAt: str(fd, "startAt") ? new Date(str(fd, "startAt")) : null,
          endAt: str(fd, "endAt") ? new Date(str(fd, "endAt")) : null,
        })
        .returning();
      id = c.id;
    },
    () => `/sales/campaigns/${id}?ok=Campaign%20created`,
  );
}

export async function generateContentAction(fd: FormData) {
  await requireUser();
  const id = str(fd, "campaignId");
  await run(`/sales/campaigns/${id}`, async () => {
    await generateCampaignContent(id, str(fd, "brief"));
    return "Content generated – review and edit before submitting";
  });
}

export async function saveContentAction(fd: FormData) {
  await requireUser();
  const id = str(fd, "campaignId");
  await run(`/sales/campaigns/${id}`, async () => {
    const c = await db.query.campaigns.findFirst({ where: eq(campaigns.id, id) });
    if (!c || !["DRAFT"].includes(c.status)) throw new Error("Only draft campaigns can be edited");
    const content = CampaignContent.parse({
      headline: str(fd, "headline"),
      facebookPost: str(fd, "facebookPost"),
      emailSubject: str(fd, "emailSubject"),
      emailBody: str(fd, "emailBody"),
      smsText: str(fd, "smsText"),
      websiteBlurb: str(fd, "websiteBlurb"),
      callToAction: str(fd, "callToAction"),
      notes: str(fd, "notes"),
    });
    await db.update(campaigns).set({ content: JSON.stringify(content) }).where(eq(campaigns.id, id));
    return "Content saved";
  });
}

export async function updateCampaignMetaAction(fd: FormData) {
  await requireUser();
  const id = str(fd, "campaignId");
  await run(`/sales/campaigns/${id}`, async () => {
    const status = str(fd, "status");
    await db
      .update(campaigns)
      .set({
        spend: num(fd, "spend"),
        budget: num(fd, "budget"),
        ...(["COMPLETED", "CANCELLED"].includes(status) ? { status, endAt: new Date() } : {}),
      })
      .where(eq(campaigns.id, id));
    return "Campaign updated";
  });
}

export async function submitLaunchAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "campaignId");
  await run(`/sales/campaigns/${id}`, async () => {
    await requestCampaignLaunch(id, user.email);
    return "Submitted for launch approval";
  });
}
