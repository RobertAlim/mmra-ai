import { and, desc, eq, type SQL } from "drizzle-orm";
import Link from "next/link";
import { addOptOutAction } from "@/app/actions/settings";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash, PageHeader, StatusBadge, Tabs } from "@/components/ui";
import { db } from "@/db";
import { messages, optOuts } from "@/db/schema";
import { CHANNELS } from "@/lib/constants";
import { transportStatus } from "@/lib/comms/transports";
import { getSetting } from "@/lib/settings";
import { appUrl, fmtDate, truncate } from "@/lib/util";
import { enforceRoute } from "@/lib/auth";

export default async function CommunicationsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const tab = ["optouts", "channels"].includes(sp.tab) ? sp.tab : "messages";
  const conds: SQL[] = [];
  if (sp.channel) conds.push(eq(messages.channel, sp.channel));
  if (sp.direction) conds.push(eq(messages.direction, sp.direction));
  if (sp.status) conds.push(eq(messages.status, sp.status));
  const [rows, opts, policies] = await Promise.all([
    tab === "messages" ? db.query.messages.findMany({ where: conds.length ? and(...conds) : undefined, orderBy: desc(messages.createdAt), limit: 300, with: { lead: true } }) : [],
    tab === "optouts" ? db.query.optOuts.findMany({ orderBy: desc(optOuts.createdAt), limit: 500 }) : [],
    getSetting("comms"),
  ]);
  const status = transportStatus();

  return (
    <>
      <PageHeader title="Customer Communications" sub="Email, Facebook Messenger, website chat and SMS – all conversations are recorded" />
      <Flash sp={sp} />
      <Tabs
        active={tab}
        items={[
          { key: "messages", label: "Messages", href: "/sales/communications" },
          { key: "channels", label: "Channels & rules", href: "/sales/communications?tab=channels" },
          { key: "optouts", label: "Opt-out records", href: "/sales/communications?tab=optouts" },
        ]}
      />
      {tab === "messages" && (
        <>
          <form className="card row">
            <select name="channel" defaultValue={sp.channel ?? ""} style={{ width: 160 }}><option value="">All channels</option>{[...CHANNELS, "PHONE_LOG"].map((c) => <option key={c}>{c}</option>)}</select>
            <select name="direction" defaultValue={sp.direction ?? ""} style={{ width: 140 }}><option value="">Both directions</option><option>INBOUND</option><option>OUTBOUND</option></select>
            <select name="status" defaultValue={sp.status ?? ""} style={{ width: 180 }}><option value="">Any status</option>{["RECEIVED", "PENDING_APPROVAL", "SENT", "FAILED", "BLOCKED", "REJECTED", "SKIPPED_DUPLICATE"].map((s) => <option key={s}>{s}</option>)}</select>
            <button type="submit">Filter</button>
          </form>
          <div className="card">
            {rows.length === 0 ? <Empty>No messages.</Empty> : (
              <table>
                <thead><tr><th>When</th><th>Lead</th><th>Channel</th><th>Dir.</th><th>Message</th><th>By</th><th>Status</th></tr></thead>
                <tbody>
                  {rows.map((m) => (
                    <tr key={m.id}>
                      <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(m.createdAt)}</td>
                      <td>{m.lead ? <Link href={`/sales/leads/${m.lead.id}`}>{m.lead.title}</Link> : "—"}</td>
                      <td className="small">{m.channel}</td>
                      <td className="small">{m.direction === "INBOUND" ? "in" : "out"}</td>
                      <td className="small">{m.subject && <b>{m.subject} – </b>}{truncate(m.body, 180)}{m.error && <div className="muted">{m.error}</div>}</td>
                      <td className="small">{m.direction === "INBOUND" ? "customer" : m.agentKey ?? "staff"}</td>
                      <td><StatusBadge status={m.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
      {tab === "channels" && (
        <div className="card">
          <table>
            <thead><tr><th>Channel</th><th>Integration</th><th>Enabled</th><th>Outbound approval</th><th>AI auto-reply</th><th className="num">Daily limit</th><th>Quiet hours</th></tr></thead>
            <tbody>
              {CHANNELS.map((c) => (
                <tr key={c}>
                  <td><b>{c}</b></td>
                  <td>{status[c].configured ? <span className="badge ok">configured</span> : <span className="badge mute">not configured</span>}<div className="small muted">{status[c].detail}</div></td>
                  <td>{policies[c].enabled ? "yes" : "no"}</td>
                  <td>{policies[c].approvalMode.replace("_", " ").toLowerCase()}</td>
                  <td>{policies[c].autoReplyInbound ? "yes" : "no"}</td>
                  <td className="num">{policies[c].dailyLimit || "∞"}</td>
                  <td>{policies[c].quietStart}–{policies[c].quietEnd}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted" style={{ marginTop: 10 }}>
            Edit rules in <Link href="/settings?tab=comms">Settings → Communications</Link>. Webhooks: Messenger <code>{appUrl()}/api/webhooks/messenger</code> · SMS (Twilio) <code>{appUrl()}/api/webhooks/sms</code> · Website chat: add <code>&lt;script src=&quot;{appUrl()}/chat-widget.js&quot; defer&gt;&lt;/script&gt;</code> to your site · Inquiry form: <code>{appUrl()}/inquiry</code>
          </p>
          <p className="small muted">Built-in safeguards: opt-out keywords (STOP/UNSUBSCRIBE) and unsubscribe links are honored automatically; SMS needs inbound contact or opt-in; Messenger replies only inside Facebook&apos;s 24-hour window; published business contacts may only be emailed; identical messages are never sent twice.</p>
        </div>
      )}
      {tab === "optouts" && (
        <>
          <form action={addOptOutAction} className="card row">
            <select name="channel" style={{ width: 160 }}><option>ALL</option>{CHANNELS.map((c) => <option key={c}>{c}</option>)}</select>
            <input name="address" placeholder="email / phone / PSID" style={{ width: 260 }} />
            <input name="reason" placeholder="Reason" style={{ width: 260 }} />
            <SubmitButton className="danger">Add opt-out</SubmitButton>
          </form>
          <div className="card">
            {opts.length === 0 ? <Empty>No opt-outs recorded.</Empty> : (
              <table>
                <thead><tr><th>When</th><th>Channel</th><th>Address</th><th>Source</th><th>Reason</th></tr></thead>
                <tbody>{opts.map((o) => <tr key={o.id}><td className="small">{fmtDate(o.createdAt)}</td><td>{o.channel}</td><td>{o.address}</td><td>{o.source}</td><td className="small">{o.reason}</td></tr>)}</tbody>
              </table>
            )}
          </div>
        </>
      )}
    </>
  );
}
