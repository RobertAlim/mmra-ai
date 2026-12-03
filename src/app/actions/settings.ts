"use server";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { knowledgeEntries, roles, sessions, userRoles, users } from "@/db/schema";
import { ROLE_KEYS } from "@/lib/rbac";
import { audit } from "@/lib/security";
import { requireAdmin, requireOwner, requirePermission } from "@/lib/auth";
import { CHANNELS, MODEL_TIERS, type ModelTier } from "@/lib/constants";
import { recordOptOut } from "@/lib/comms/optout";
import { hashPassword } from "@/lib/password";
import { getSetting, setSetting, type ApprovalMode } from "@/lib/settings";
import { bool, num, run, str } from "./helpers";

export async function saveCompanyAction(fd: FormData) {
  await requireAdmin();
  await run("/settings", async () => {
    const c = await getSetting("company");
    await setSetting("company", {
      ...c,
      name: str(fd, "name") || c.name,
      tagline: str(fd, "tagline"),
      address: str(fd, "address"),
      phone: str(fd, "phone"),
      email: str(fd, "email"),
      website: str(fd, "website"),
      tin: str(fd, "tin"),
      currency: str(fd, "currency") || "PHP",
      timezone: str(fd, "timezone") || "Asia/Manila",
    });
    return "Company profile saved";
  });
}

export async function saveAiAction(fd: FormData) {
  await requireOwner();
  await run("/settings?tab=ai", async () => {
    const ai = await getSetting("ai");
    const provider = str(fd, "provider") === "openai" ? "openai" : "anthropic";
    for (const p of ["anthropic", "openai"] as const)
      for (const t of MODEL_TIERS) ai.models[p][t] = str(fd, `model:${p}:${t}`) || ai.models[p][t];
    for (const purpose of Object.keys(ai.purposeTiers)) {
      const t = str(fd, `purpose:${purpose}`) as ModelTier;
      if (MODEL_TIERS.includes(t)) ai.purposeTiers[purpose] = t;
    }
    ai.provider = provider;
    ai.maxOutputTokens = Math.max(256, num(fd, "maxOutputTokens") ?? ai.maxOutputTokens);
    ai.monthlyBudget = Math.max(0, num(fd, "monthlyBudget") ?? 0);
    ai.costCurrency = str(fd, "costCurrency") || "USD";
    await setSetting("ai", ai);
    return "AI settings saved";
  });
}

export async function savePricingAction(fd: FormData) {
  await requireOwner();
  await run("/settings?tab=pricing", async () => {
    const p = await getSetting("pricing");
    await setSetting("pricing", {
      ...p,
      vatRatePct: num(fd, "vatRatePct"),
      installCostPerCamera: num(fd, "installCostPerCamera"),
      cableCostPerMeter: num(fd, "cableCostPerMeter"),
      mobilizationCost: num(fd, "mobilizationCost"),
      minMarginPct: num(fd, "minMarginPct"),
      quoteValidityDays: Math.max(1, num(fd, "quoteValidityDays") ?? 30),
      defaultPaymentTerms: str(fd, "defaultPaymentTerms"),
      defaultWarrantyTerms: str(fd, "defaultWarrantyTerms"),
    });
    return "Pricing rules saved";
  });
}

export async function saveCommsAction(fd: FormData) {
  await requireOwner();
  await run("/settings?tab=comms", async () => {
    const comms = await getSetting("comms");
    for (const ch of CHANNELS) {
      const mode = str(fd, `${ch}:approvalMode`) as ApprovalMode;
      comms[ch] = {
        enabled: bool(fd, `${ch}:enabled`),
        approvalMode: ["ALWAYS", "FIRST_CONTACT", "NEVER"].includes(mode) ? mode : "ALWAYS",
        autoReplyInbound: bool(fd, `${ch}:autoReplyInbound`),
        dailyLimit: Math.max(0, num(fd, `${ch}:dailyLimit`) ?? 0),
        quietStart: str(fd, `${ch}:quietStart`) || "20:00",
        quietEnd: str(fd, `${ch}:quietEnd`) || "08:00",
      };
    }
    await setSetting("comms", comms);
    const f = await getSetting("followups");
    const intervals = str(fd, "intervalsDays").split(",").map((x) => Number(x.trim())).filter((n) => n > 0);
    const reminders = str(fd, "proposalReminderDays").split(",").map((x) => Number(x.trim())).filter((n) => n > 0);
    await setSetting("followups", {
      ...f,
      intervalsDays: intervals.length ? intervals : f.intervalsDays,
      maxAttempts: Math.max(0, num(fd, "maxAttempts") ?? f.maxAttempts),
      proposalReminderDays: reminders.length ? reminders : f.proposalReminderDays,
      defaultChannel: (["EMAIL", "SMS", "MESSENGER"].includes(str(fd, "defaultChannel")) ? str(fd, "defaultChannel") : "EMAIL") as "EMAIL",
    });
    const s = await getSetting("sales");
    await setSetting("sales", {
      ...s,
      proposalSendRequiresApproval: bool(fd, "proposalSendRequiresApproval"),
      notifyOnStrongInterest: bool(fd, "notifyOnStrongInterest"),
      strongInterestScore: num(fd, "strongInterestScore") ?? s.strongInterestScore,
      staleLeadDays: Math.max(1, num(fd, "staleLeadDays") ?? s.staleLeadDays),
    });
    return "Communication & follow-up rules saved";
  });
}

export async function saveKnowledgeAction(fd: FormData) {
  const user = await requireAdmin();
  await run("/settings/knowledge", async () => {
    const id = str(fd, "entryId");
    const approved = user.role === "OWNER" ? bool(fd, "approved") : false;
    if (!str(fd, "title") || !str(fd, "content")) throw new Error("Title and content are required");
    if (id) await db.update(knowledgeEntries).set({ title: str(fd, "title"), content: str(fd, "content"), approved }).where(eq(knowledgeEntries.id, id));
    else await db.insert(knowledgeEntries).values({ title: str(fd, "title"), content: str(fd, "content"), approved });
    return user.role === "OWNER" ? "Saved" : "Saved – the owner must approve it before AI agents use it";
  });
}

export async function deleteKnowledgeAction(fd: FormData) {
  await requireOwner();
  await run("/settings/knowledge", async () => {
    await db.delete(knowledgeEntries).where(eq(knowledgeEntries.id, str(fd, "entryId")));
    return "Deleted";
  });
}

export async function saveUserAction(fd: FormData) {
  const me = await requirePermission("users.manage");
  await run("/settings/users", async () => {
    const id = str(fd, "userId");
    const wanted = ROLE_KEYS.filter((k) => fd.get(`role:${k}`) === "on");
    if (wanted.length === 0) throw new Error("Choose at least one role");
    const password = str(fd, "password");
    if (password && password.length < 10) throw new Error("Passwords must be at least 10 characters");
    const roleRows = await db.select().from(roles).where(inArray(roles.key, wanted));
    let userId = id;
    if (id) {
      if (id === me.id && !wanted.includes("OWNER") && me.roles.includes("OWNER")) throw new Error("You cannot remove your own owner role");
      const active = bool(fd, "active");
      if (id === me.id && !active) throw new Error("You cannot deactivate yourself");
      await db
        .update(users)
        .set({ name: str(fd, "name"), phone: str(fd, "phone"), active, ...(password ? { passwordHash: hashPassword(password) } : {}) })
        .where(eq(users.id, id));
      if (!active || password) await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt)));
    } else {
      if (!str(fd, "email") || !password) throw new Error("Email and a password of 10+ characters are required");
      const [u] = await db.insert(users).values({ email: str(fd, "email").toLowerCase(), name: str(fd, "name") || str(fd, "email"), phone: str(fd, "phone"), passwordHash: hashPassword(password) }).returning();
      userId = u.id;
    }
    await db.delete(userRoles).where(eq(userRoles.userId, userId));
    await db.insert(userRoles).values(roleRows.map((r) => ({ userId, roleId: r.id })));
    await audit({ actorType: "USER", actorId: me.id, actorLabel: me.email, action: id ? "user.update" : "user.create", entityType: "user", entityId: userId, detail: { roles: wanted, passwordChanged: !!password } });
    return id ? "User updated" : "User created";
  });
}

export async function addOptOutAction(fd: FormData) {
  await requireAdmin();
  await run("/sales/communications?tab=optouts", async () => {
    const channel = str(fd, "channel");
    if (![...CHANNELS, "ALL"].includes(channel as never)) throw new Error("Choose a channel");
    if (!str(fd, "address")) throw new Error("Enter an address");
    await recordOptOut({ channel, address: str(fd, "address"), source: "MANUAL", reason: str(fd, "reason") });
    return "Opt-out recorded";
  });
}
