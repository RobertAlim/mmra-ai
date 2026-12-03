/**
 * Authentication: database-backed sessions (random token in an httpOnly cookie, only its SHA-256 hash
 * stored), scrypt password hashes, login rate limiting, and permission checks.
 */
import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db } from "@/db";
import { permissions, rolePermissions, roles, sessions, userRoles, users } from "@/db/schema";
import { type Permission } from "./rbac";
import { sha256 } from "./util";
export { hashPassword, verifyPassword } from "./password";

const COOKIE = "mmra_session";
const MAX_AGE_SEC = 60 * 60 * 12;

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  /** Highest-ranked role (for display and legacy checks). */
  role: string;
  roles: string[];
  permissions: string[];
  sessionId: string;
};

export async function requestMeta() {
  const h = await headers();
  return {
    ip: (h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "").split(",")[0].trim(),
    userAgent: (h.get("user-agent") ?? "").slice(0, 300),
  };
}

export async function createSession(userId: string) {
  const token = randomBytes(32).toString("base64url");
  const meta = await requestMeta();
  await db.insert(sessions).values({
    userId,
    tokenHash: sha256(token),
    ip: meta.ip,
    userAgent: meta.userAgent,
    expiresAt: new Date(Date.now() + MAX_AGE_SEC * 1000),
  });
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && (process.env.APP_URL ?? "").startsWith("https"),
    path: "/",
    maxAge: MAX_AGE_SEC,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.tokenHash, sha256(token)));
  jar.delete(COOKIE);
}

/** Loads roles and permissions for a user. */
export async function loadAccess(userId: string) {
  const rows = await db
    .select({ roleKey: roles.key, rank: roles.rank, perm: permissions.key })
    .from(userRoles)
    .innerJoin(roles, eq(userRoles.roleId, roles.id))
    .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .leftJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
    .where(eq(userRoles.userId, userId));
  const roleRank = new Map<string, number>();
  const perms = new Set<string>();
  for (const r of rows) {
    roleRank.set(r.roleKey, r.rank);
    if (r.perm) perms.add(r.perm);
  }
  const ordered = [...roleRank.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  return { roles: ordered, permissions: [...perms] };
}

export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const row = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, sha256(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const hit = row[0];
  if (!hit || !hit.user.active || hit.user.deletedAt) return null;
  // Touch at most every 5 minutes.
  if (Date.now() - hit.session.lastSeenAt.getTime() > 5 * 60_000) {
    await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, hit.session.id));
  }
  const access = await loadAccess(hit.user.id);
  return {
    id: hit.user.id,
    email: hit.user.email,
    name: hit.user.name,
    role: access.roles[0] ?? "NONE",
    roles: access.roles,
    permissions: access.permissions,
    sessionId: hit.session.id,
  };
});

export function hasPermission(user: Pick<SessionUser, "permissions"> | null | undefined, ...anyOf: Permission[]) {
  return !!user && anyOf.some((p) => user.permissions.includes(p));
}

export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** Throws unless the user has at least one of the given permissions. */
export async function requirePermission(...anyOf: Permission[]) {
  const user = await requireUser();
  if (!hasPermission(user, ...anyOf)) throw new Error("You do not have permission for this action.");
  return user;
}

export async function requireRole(...roleKeys: string[]) {
  const user = await requireUser();
  if (!roleKeys.some((r) => user.roles.includes(r))) throw new Error(`This action requires role: ${roleKeys.join(" or ")}`);
  return user;
}

export const requireOwner = () => requireRole("OWNER");
export const requireAdmin = () => requireRole("OWNER", "ADMIN");

/**
 * Page-level guard: checks the current route against ROUTE_PERMISSIONS (lib/rbac.ts).
 * Called at the top of every page so data is never loaded for unauthorized users.
 */
export async function enforceRoute() {
  const user = await requireUser();
  const pathname = (await headers()).get("x-pathname") ?? "/";
  const { canAccessRoute } = await import("./rbac");
  if (!canAccessRoute(user.permissions, pathname)) redirect("/denied");
  return user;
}
