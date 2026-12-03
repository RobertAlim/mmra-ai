import Link from "next/link";
import { Fragment } from "react";
import { STAGE_LABEL } from "@/lib/constants";

export function PageHeader({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className="topbar">
      <div>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {children && <div className="row">{children}</div>}
    </div>
  );
}

export function Flash({ sp }: { sp: Record<string, string | string[] | undefined> }) {
  const ok = typeof sp.ok === "string" ? sp.ok : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  if (!ok && !error) return null;
  return <div className={`flash ${error ? "error" : "ok"}`}>{error ?? ok}</div>;
}

export function Stat({ label, value, hint, href }: { label: string; value: React.ReactNode; hint?: string; href?: string }) {
  const inner = (
    <div className="stat">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
  return href ? <Link href={href} style={{ color: "inherit", textDecoration: "none" }}>{inner}</Link> : inner;
}

const STAGE_TONE: Record<string, string> = {
  WON: "ok",
  PROJECT_ACTIVATED: "ok",
  DEAL_APPROVED: "ok",
  LOST: "bad",
  DISQUALIFIED: "mute",
  AWAITING_OWNER_APPROVAL: "warn",
  PROJECT_AWAITING_AUTHORIZATION: "warn",
};
export function StageBadge({ stage }: { stage: string }) {
  return <span className={`badge ${STAGE_TONE[stage] ?? ""}`}>{STAGE_LABEL[stage] ?? stage}</span>;
}

const STATUS_TONE: Record<string, string> = {
  SENT: "ok",
  APPROVED: "ok",
  SUCCESS: "ok",
  DONE: "ok",
  ACTIVE: "ok",
  AUTHORIZED: "ok",
  CUSTOMER_ACCEPTED: "ok",
  RECEIVED: "",
  PENDING: "warn",
  PENDING_APPROVAL: "warn",
  PENDING_SEND_APPROVAL: "warn",
  AWAITING_AUTHORIZATION: "warn",
  REVISION_REQUESTED: "warn",
  QUEUED: "warn",
  OPEN: "warn",
  FAILED: "bad",
  REJECTED: "bad",
  BLOCKED: "bad",
  CUSTOMER_DECLINED: "bad",
  CANCELLED: "mute",
  SKIPPED: "mute",
  SKIPPED_DUPLICATE: "mute",
  SUPERSEDED: "mute",
  DRAFT: "mute",
  HIGH: "bad",
  MEDIUM: "warn",
  LOW: "mute",
};
export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${STATUS_TONE[status] ?? ""}`}>{status.replaceAll("_", " ").toLowerCase()}</span>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="muted" style={{ padding: "12px 0" }}>{children}</p>;
}

export function Tabs({ items, active }: { items: { href: string; label: string; key: string }[]; active: string }) {
  return (
    <div className="tabs">
      {items.map((t) => (
        <Link key={t.key} href={t.href} className={t.key === active ? "active" : ""}>
          {t.label}
        </Link>
      ))}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint && <div className="small muted">{hint}</div>}
    </div>
  );
}

export function KV({ entries }: { entries: [string, React.ReactNode][] }) {
  return (
    <dl className="kv">
      {entries.map(([k, v]) => (
        <Fragment key={k}>
          <dt>{k}</dt>
          <dd>{v ?? "—"}</dd>
        </Fragment>
      ))}
    </dl>
  );
}
