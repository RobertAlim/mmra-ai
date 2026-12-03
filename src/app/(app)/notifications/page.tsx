import { and, desc, eq, isNull, or } from "drizzle-orm";
import Link from "next/link";
import { markNotificationsReadAction } from "@/app/actions/workforce";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { notifications } from "@/db/schema";
import { enforceRoute } from "@/lib/auth";
import { fmtDate } from "@/lib/util";

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const rows = await db.query.notifications.findMany({
    where: and(or(isNull(notifications.userId), eq(notifications.userId, user.id)), or(isNull(notifications.roleKey), ...user.roles.map((r) => eq(notifications.roleKey, r)))),
    orderBy: desc(notifications.createdAt),
    limit: 200,
  });
  return (
    <>
      <PageHeader title="Notifications">
        <form action={markNotificationsReadAction}><SubmitButton className="secondary">Mark all read</SubmitButton></form>
      </PageHeader>
      <Flash sp={sp} />
      <div className="card">
        {rows.length === 0 ? <Empty>No notifications.</Empty> : (
          <ul className="timeline">
            {rows.map((n) => (
              <li key={n.id} style={{ opacity: n.readAt ? 0.6 : 1 }}>
                <span className={`badge ${n.level === "URGENT" ? "bad" : n.level === "IMPORTANT" ? "warn" : ""}`}>{n.level.toLowerCase()}</span>{" "}
                {n.link ? <Link href={n.link}>{n.title}</Link> : <b>{n.title}</b>} <span className="small muted">– {n.body} · {fmtDate(n.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
