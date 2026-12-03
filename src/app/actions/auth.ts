"use server";
import { and, eq, isNull } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { users } from "@/db/schema";
import { createSession, destroySession, getCurrentUser, requestMeta, verifyPassword } from "@/lib/auth";
import { audit, clearRateLimit, rateLimit } from "@/lib/security";

const GENERIC = "/login?error=Invalid%20email%20or%20password";

export async function loginAction(fd: FormData) {
  const email = String(fd.get("email") ?? "").trim().toLowerCase().slice(0, 200);
  const password = String(fd.get("password") ?? "").slice(0, 200);
  const { ip } = await requestMeta();
  const okEmail = await rateLimit(`login:email:${email}`, 5, 15 * 60);
  const okIp = await rateLimit(`login:ip:${ip || "unknown"}`, 30, 15 * 60);
  if (!okEmail || !okIp) {
    await audit({ actorType: "PUBLIC", action: "auth.login.rate_limited", detail: email, ip });
    redirect("/login?error=Too%20many%20attempts.%20Try%20again%20in%2015%20minutes.");
  }
  const user = await db.query.users.findFirst({ where: and(eq(users.email, email), isNull(users.deletedAt)) });
  if (!user || !user.active || !verifyPassword(password, user.passwordHash)) {
    await audit({ actorType: "PUBLIC", action: "auth.login.failed", detail: email, ip });
    redirect(GENERIC);
  }
  await clearRateLimit(`login:email:${email}`);
  await createSession(user.id);
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.email, action: "auth.login", ip });
  redirect("/");
}

export async function logoutAction() {
  const user = await getCurrentUser();
  await destroySession();
  if (user) await audit({ actorType: "USER", actorId: user.id, actorLabel: user.email, action: "auth.logout" });
  redirect("/login");
}
