import { and, count, desc, isNull, or, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { AccessDenied } from "@/components/shell/AccessDenied";
import { AppHeader } from "@/components/shell/Header";
import { visibleNav } from "@/components/shell/nav";
import { SidebarBrand, SidebarFooter, SidebarNav } from "@/components/shell/Sidebar";
import { db } from "@/db";
import { notifications } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { canAccessRoute, ROLE_NAME } from "@/lib/rbac";

export const dynamic = "force-dynamic";

function ago(d: Date) {
  const m = Math.round((Date.now() - d.getTime()) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const pathname = (await headers()).get("x-pathname") ?? "/";
  const nav = visibleNav(user.permissions);
  const mine = or(isNull(notifications.userId), eq(notifications.userId, user.id));
  const forRole = or(isNull(notifications.roleKey), ...user.roles.map((r) => eq(notifications.roleKey, r)));
  const [[{ n: unread }], latest] = await Promise.all([
    db.select({ n: count() }).from(notifications).where(and(isNull(notifications.readAt), mine, forRole)),
    db.query.notifications.findMany({ where: and(mine, forRole), orderBy: desc(notifications.createdAt), limit: 6 }),
  ]);
  const quickLinks = nav.flatMap((g) => (g.href ? [{ href: g.href, label: g.label }] : (g.links ?? []).filter((l) => !l.phase).map((l) => ({ href: l.href, label: l.label })))).slice(0, 12);

  return (
    <div className="mmra-bg flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-[270px] shrink-0 flex-col overflow-y-auto bg-[#121412] bg-[radial-gradient(400px_300px_at_0%_0%,rgba(132,204,22,0.12),transparent)] lg:flex">
        <SidebarBrand />
        <SidebarNav nav={nav} />
        <div className="flex-1" />
        <SidebarFooter />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <AppHeader
          user={{ name: user.name, roleName: user.roles.map((r) => ROLE_NAME[r] ?? r).join(" / ") || "No role", canManageUsers: user.permissions.includes("users.manage") }}
          nav={nav}
          unread={unread}
          notifications={latest.map((n) => ({ id: n.id, level: n.level, title: n.title, body: n.body, link: n.link, ago: ago(n.createdAt) }))}
          quickLinks={quickLinks}
        />
        <main className="min-w-0 flex-1 px-4 pb-16 md:px-8">{canAccessRoute(user.permissions, pathname) ? children : <AccessDenied />}</main>
      </div>
    </div>
  );
}
