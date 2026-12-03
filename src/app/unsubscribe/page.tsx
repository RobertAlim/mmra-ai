import { confirmUnsubscribeAction } from "@/app/actions/public";
import { parseUnsubscribeToken } from "@/lib/comms/optout";

export const dynamic = "force-dynamic";

export default async function UnsubscribePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const parsed = sp.t && sp.s ? parseUnsubscribeToken(sp.t, sp.s) : null;
  return (
    <div style={{ maxWidth: 480, margin: "60px auto", padding: "0 16px" }}>
      <div className="card">
        <h1>Unsubscribe</h1>
        {sp.done ? (
          <p>You have been unsubscribed. You will not receive further emails from us.</p>
        ) : sp.invalid || !parsed ? (
          <p>This unsubscribe link is invalid or incomplete. Reply to any of our emails with “unsubscribe” and we will remove you.</p>
        ) : (
          <form action={confirmUnsubscribeAction}>
            <input type="hidden" name="t" value={sp.t} />
            <input type="hidden" name="s" value={sp.s} />
            <p>Stop all emails to <b>{parsed.email}</b>?</p>
            <button type="submit">Unsubscribe</button>
          </form>
        )}
      </div>
    </div>
  );
}
