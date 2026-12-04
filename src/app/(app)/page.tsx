import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ClipboardList,
  Clock,
  Cog,
  FileSignature,
  FileText,
  Layers,
  Plus,
  ReceiptText,
  Sparkles,
  TriangleAlert,
  Users,
} from "lucide-react";
import Link from "next/link";
import { ceoBriefingAction } from "@/app/actions/workforce";
import { AreaLineChart, DonutChart } from "@/components/dashboard/charts";
import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Flash } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { APPROVAL_TYPES, type ApprovalType } from "@/lib/constants";
import { dashboardData } from "@/lib/dashboard";
import { cn } from "@/lib/cn";
import { money } from "@/lib/util";

function ago(d: Date) {
  const m = Math.round((Date.now() - d.getTime()) / 60000);
  if (m < 60) return `${Math.max(1, m)} min${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} hour${h === 1 ? "" : "s"} ago` : `${Math.round(h / 24)} day(s) ago`;
}

function Trend({ value }: { value: number | null }) {
  if (value === null) return <span className="text-xs font-semibold text-lime-700">new</span>;
  if (value === 0) return <span className="text-xs text-neutral-400">±0%</span>;
  const up = value > 0;
  return (
    <span className={cn("inline-flex items-center text-xs font-semibold", up ? "text-green-600" : "text-red-600")}>
      {up ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
      {up ? "+" : ""}
      {value}%
    </span>
  );
}

function Kpi({ icon: Icon, title, value, sub, trend, href, tone = "lime" }: { icon: typeof Users; title: string; value: number; sub: string; trend?: number | null; href: string; tone?: "lime" | "violet" | "orange" | "sky" }) {
  const tones = { lime: "bg-lime-100 text-lime-700", violet: "bg-violet-100 text-violet-600", orange: "bg-orange-100 text-orange-600", sky: "bg-sky-100 text-sky-700" };
  return (
    <Link href={href} className="block" style={{ textDecoration: "none", color: "inherit" }}>
      <Card className="h-full p-4 transition hover:-translate-y-0.5 hover:shadow-lg">
        <div className="flex items-center gap-2.5">
          <span className={cn("flex size-9 items-center justify-center rounded-xl", tones[tone])}><Icon className="size-5" /></span>
          <span className="text-sm leading-tight font-semibold">{title}</span>
        </div>
        <div className="mt-3 flex items-end justify-between gap-2">
          <span className="text-3xl font-bold tracking-tight">{value}</span>
          {trend !== undefined && <Trend value={trend} />}
        </div>
        <div className="mt-0.5 text-xs text-neutral-500">{sub}</div>
      </Card>
    </Link>
  );
}

const STATUS_BADGE: Record<string, "green" | "yellow" | "blue" | "gray" | "default" | "red"> = {
  PLANNING: "gray",
  SITE_INSPECTION: "yellow",
  TECHNICAL_DESIGN: "green",
  QUOTATION: "default",
  PROPOSAL: "default",
  AWAITING_AUTHORIZATION: "yellow",
  IN_PROGRESS: "blue",
  COMPLETED: "green",
  ON_HOLD: "red",
  CANCELLED: "gray",
};

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const sp = await searchParams;
  const technicianOnly = !hasPermission(user, "projects.view") && hasPermission(user, "projects.view_assigned");
  const d = await dashboardData({ technicianId: technicianOnly ? user.id : undefined });
  const showMoney = hasPermission(user, "dashboard.financials");
  const firstName = user.name.split(/\s+/)[0];

  const actions = [
    { href: "/sales/leads/new", label: "New Lead", icon: Plus, perm: hasPermission(user, "leads.manage"), primary: true },
    { href: "/projects/new", label: "New Project", icon: Layers, perm: hasPermission(user, "projects.manage") },
    { href: "/inspections", label: "Site Inspection", icon: ClipboardList, perm: hasPermission(user, "inspections.view", "inspections.edit_assigned") },
    { href: "/quotations", label: "Quotations", icon: ReceiptText, perm: hasPermission(user, "quotations.view") },
    { href: "/proposals", label: "Generate Proposal", icon: FileText, perm: hasPermission(user, "proposals.manage") },
  ].filter((a) => a.perm);

  return (
    <div className="space-y-5">
      <Flash sp={sp} />

      {/* Hero */}
      <section className="relative overflow-hidden rounded-3xl">
        <div className="relative z-10 py-2 pr-4 xl:pr-[400px]">
          <h1 className="text-3xl font-extrabold tracking-tight text-neutral-900 md:text-[2.6rem] md:leading-tight">
            Welcome back, {firstName}! <span aria-hidden>👋</span>
          </h1>
          <p className="text-lg font-medium text-neutral-800 md:text-xl">Your CCTV Project Operations Dashboard</p>
          <p className="mt-3 max-w-md text-neutral-700">From client requirements to proposals — all in one AI-powered platform.</p>
          <div className="mt-5 grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:gap-3">
            {actions.map((a) => (
              <Button key={a.href} asChild variant={a.primary ? "default" : "secondary"} className="h-10 px-3.5 text-[13px] sm:h-11 sm:px-4 sm:text-sm">
                <Link href={a.href} style={{ textDecoration: "none" }}>
                  <a.icon /> {a.label}
                </Link>
              </Button>
            ))}
          </div>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/hero-camera.jpg"
          alt=""
          aria-hidden
          className="pointer-events-none absolute top-0 right-0 hidden h-full max-h-[250px] w-[390px] object-cover object-left xl:block"
          style={{ maskImage: "linear-gradient(to left, black 65%, transparent)", WebkitMaskImage: "linear-gradient(to left, black 65%, transparent)" }}
        />
      </section>

      <div className="grid grid-cols-1 gap-5 2xl:grid-cols-[1fr_390px]">
        <div className="min-w-0 space-y-5">
          {/* KPIs */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Kpi icon={Users} tone="violet" title="Leads" value={d.kpis.leadsThisMonth} sub="This month" trend={d.kpis.leadsTrend} href="/sales/leads" />
            <Kpi icon={Layers} title="Active Projects" value={d.kpis.activeProjects} sub="Ongoing" trend={d.kpis.projectsTrend} href="/projects" />
            <Kpi icon={ClipboardList} tone="orange" title="Site Inspections" value={d.kpis.siteInspections} sub="Not yet validated" href="/inspections" />
            <Kpi icon={Cog} tone="sky" title="Technical Assessments" value={d.kpis.technicalPending} sub="Awaiting validation" href="/technical?status=FOR_VALIDATION" />
            <Kpi icon={ReceiptText} tone="violet" title="Quotations" value={d.kpis.quotationsPending} sub="Awaiting owner approval" href="/quotations?status=PENDING_APPROVAL" />
            <Kpi icon={FileSignature} tone="orange" title="Proposals" value={d.kpis.proposalsPending} sub="Awaiting owner release" href="/proposals?status=PENDING_APPROVAL" />
          </div>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            <Card>
              <CardHeader><CardTitle>Project Pipeline</CardTitle></CardHeader>
              <CardContent className="flex flex-col items-center gap-6 sm:flex-row">
                <DonutChart data={d.pipeline} total={d.pipelineTotal} label="Projects" />
                <ul className="w-full space-y-2">
                  {d.pipeline.map((p) => (
                    <li key={p.label} className="flex items-center gap-2.5 text-sm">
                      <span className="size-3 rounded-sm" style={{ background: p.color }} />
                      <span className="flex-1">{p.label}</span>
                      <span className="font-semibold">{p.value}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Monthly Activity</CardTitle></CardHeader>
              <CardContent><AreaLineChart points={d.activity} /></CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Layers className="size-5 text-lime-700" /> Recent Projects</CardTitle>
              <Link href="/projects" className="flex items-center gap-1 text-sm font-semibold">View All Projects <ArrowRight className="size-4" /></Link>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {d.recent.length === 0 ? (
                <p className="py-6 text-center text-neutral-500">No projects yet. Create one from a lead or with “New Project”.</p>
              ) : (
                <table data-slot="table" className="w-full min-w-[720px] text-sm">
                  <thead>
                    <tr className="bg-neutral-50 text-left text-neutral-700">
                      <th className="rounded-l-xl px-3 py-2.5 font-semibold">Project Code</th>
                      <th className="px-3 py-2.5 font-semibold">Client</th>
                      <th className="px-3 py-2.5 font-semibold">Project Name</th>
                      <th className="px-3 py-2.5 font-semibold">Status</th>
                      <th className="px-3 py-2.5 font-semibold">Progress</th>
                      <th className="rounded-r-xl px-3 py-2.5 font-semibold">Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.recent.map((p) => (
                      <tr key={p.id} className="border-b border-neutral-100 last:border-0">
                        <td className="px-3 py-2.5 whitespace-nowrap"><Link href={`/projects/${p.id}`} className="font-medium text-neutral-900">{p.code}</Link></td>
                        <td className="px-3 py-2.5">{p.client?.name ?? "—"}</td>
                        <td className="px-3 py-2.5">{p.name}</td>
                        <td className="px-3 py-2.5"><Badge variant={STATUS_BADGE[p.status] ?? "gray"}>{p.statusLabel}</Badge></td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-3"><Progress value={p.progress} className="w-28" /><span className="text-xs font-medium">{p.progress}%</span></div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-neutral-600">{p.updatedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right column */}
        <div className="space-y-5">
          <div className="rounded-2xl bg-[#171a16] p-5 text-white shadow-xl">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h3 className="m-0 flex items-center gap-2 text-xl font-semibold"><Sparkles className="size-5 text-lime-400" /> AI Agents</h3>
              <span className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs", d.systemStatus === "All Systems Online" ? "bg-white/10 text-white" : "bg-yellow-400/15 text-yellow-300")}>
                <span className={cn("size-2 rounded-full", d.systemStatus === "All Systems Online" ? "bg-lime-400" : "bg-yellow-400")} />
                {d.systemStatus}
              </span>
            </div>
            <ul className="space-y-1">
              {d.agentPanel.map((a) => (
                <li key={a.id}>
                  <Link href={`/workforce/${a.id}`} className="flex items-center gap-3 rounded-xl border-b border-white/5 px-1 py-2.5 text-white hover:bg-white/5" style={{ textDecoration: "none" }}>
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-lime-400/15 text-lime-300"><Cog className="size-5" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{a.name}</span>
                      <span className="block truncate text-xs text-neutral-400">{a.role}</span>
                    </span>
                    {a.ok ? (
                      <span className="flex size-6 items-center justify-center rounded-full bg-lime-400 text-neutral-900"><Check className="size-4" /></span>
                    ) : (
                      <span title={!a.active ? "Inactive" : a.failed ? `${a.failed} failure(s) in the last hour` : "AI provider not configured"} className="flex size-6 items-center justify-center rounded-full bg-yellow-400 text-neutral-900"><TriangleAlert className="size-3.5" /></span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
            {hasPermission(user, "reports.view") && (
              <form action={ceoBriefingAction} className="mt-3">
                <SubmitButton className="secondary small">Ask the Coordinator for today&apos;s briefing</SubmitButton>
              </form>
            )}
          </div>

          {hasPermission(user, "approvals.view") && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Clock className="size-5 text-lime-700" /> Pending Approvals</CardTitle>
                <Link href="/approvals" className="text-sm font-semibold">View All ›</Link>
              </CardHeader>
              <CardContent className="space-y-1">
                {d.approvals.length === 0 && <p className="py-4 text-center text-neutral-500">Nothing waiting for a decision.</p>}
                {d.approvals.slice(0, 4).map((a) => (
                  <Link key={a.id} href={a.type === "PROJECT_ACTIVATION" ? `/sales/handoffs/${a.entityId}` : `/approvals/${a.id}`} className="flex items-start gap-3 rounded-xl border-b border-neutral-100 p-2 text-neutral-900 last:border-0 hover:bg-neutral-50" style={{ textDecoration: "none" }}>
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-600"><FileText className="size-5" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{APPROVAL_TYPES[a.type as ApprovalType] ?? a.type}{a.project ? ` – ${a.project.code}` : ""}</span>
                      <span className="block truncate text-xs text-neutral-500">{a.lead?.company?.name ?? a.lead?.title ?? a.title}</span>
                    </span>
                    <span className="text-right">
                      {showMoney && a.amount !== null && <span className="block text-sm font-semibold">{money(a.amount)}</span>}
                      <span className="block text-[11px] text-neutral-500">{ago(a.createdAt)}</span>
                    </span>
                  </Link>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
