import type { Permission } from "@/lib/rbac";

export type NavLink = { href: string; label: string; perm: Permission[]; phase?: number };
export type NavGroup = { key: string; label: string; icon: string; href?: string; perm: Permission[]; links?: NavLink[] };

/** Sidebar structure (mirrors the approved dashboard design). Items are hidden without permission. */
export const NAV: NavGroup[] = [
  { key: "dashboard", label: "Dashboard", icon: "home", href: "/", perm: ["dashboard.view"] },
  {
    key: "leads",
    label: "Leads & Clients",
    icon: "users",
    perm: ["leads.view", "clients.view"],
    links: [
      { href: "/sales/leads", label: "Leads", perm: ["leads.view"] },
      { href: "/clients", label: "Clients", perm: ["clients.view"] },
      { href: "/sales/pipeline", label: "Sales pipeline", perm: ["leads.view"] },
      { href: "/sales/follow-ups", label: "Follow-ups", perm: ["leads.view"] },
      { href: "/sales/communications", label: "Communications", perm: ["communications.view"] },
      { href: "/sales/campaigns", label: "Campaigns", perm: ["campaigns.manage"] },
      { href: "/sales", label: "Sales & marketing overview", perm: ["leads.view"] },
    ],
  },
  {
    key: "projects",
    label: "Projects",
    icon: "layers",
    perm: ["projects.view", "projects.view_assigned"],
    links: [
      { href: "/projects", label: "All projects", perm: ["projects.view", "projects.view_assigned"] },
      { href: "/projects/new", label: "New project", perm: ["projects.manage"] },
      { href: "/tasks", label: "Tasks", perm: ["tasks.view"] },
    ],
  },
  {
    key: "inspections",
    label: "Site Inspections",
    icon: "clipboard",
    perm: ["inspections.view", "inspections.edit_assigned"],
    links: [
      { href: "/inspections", label: "Inspections", perm: ["inspections.view", "inspections.edit_assigned"] },
      { href: "/inspections/new", label: "New inspection", perm: ["inspections.manage", "inspections.edit_assigned"] },
    ],
  },
  {
    key: "technical",
    label: "Technical",
    icon: "cog",
    perm: ["technical.view"],
    links: [{ href: "/technical", label: "Technical assessments", perm: ["technical.view"] }],
  },
  {
    key: "quotations",
    label: "Quotations",
    icon: "dollar",
    perm: ["quotations.view"],
    links: [
      { href: "/quotations", label: "Quotations", perm: ["quotations.view"] },
      { href: "/approvals", label: "Approvals", perm: ["approvals.view"] },
      { href: "/sales/proposals", label: "Legacy quotes (read only)", perm: ["quotations.view"] },
      { href: "/sales/approvals", label: "Sales approvals", perm: ["approvals.view"] },
    ],
  },
  {
    key: "proposals",
    label: "Proposals",
    icon: "file",
    perm: ["proposals.view"],
    links: [
      { href: "/proposals", label: "Client proposals", perm: ["proposals.view"] },
      { href: "/proposals/templates", label: "Templates", perm: ["proposals.manage"] },
    ],
  },
  {
    key: "pricing",
    label: "Pricing & Suppliers",
    icon: "boxes",
    perm: ["pricing.view"],
    links: [
      { href: "/pricing/items", label: "Items & prices", perm: ["pricing.view"] },
      { href: "/pricing/compare", label: "Price comparison", perm: ["pricing.view"] },
      { href: "/pricing/suppliers", label: "Suppliers", perm: ["pricing.view"] },
      { href: "/pricing/markups", label: "Markup rules", perm: ["pricing.view"] },
    ],
  },
  {
    key: "agents",
    label: "AI Agents",
    icon: "sparkles",
    perm: ["agents.view"],
    links: [
      { href: "/workforce", label: "AI agents", perm: ["agents.view"] },
      { href: "/workforce/costs", label: "AI usage & costs", perm: ["ai_costs.view"] },
      { href: "/logs", label: "Execution logs", perm: ["audit.view"] },
    ],
  },
  {
    key: "reports",
    label: "Reports",
    icon: "chart",
    perm: ["reports.view"],
    links: [{ href: "/sales/analytics", label: "Sales analytics", perm: ["reports.view"] }],
  },
  {
    key: "admin",
    label: "Administration",
    icon: "shield",
    perm: ["approvals.view", "users.manage", "settings.manage", "audit.view"],
    links: [
      { href: "/approvals", label: "Approval dashboard", perm: ["approvals.view"] },
      { href: "/settings/users", label: "Users & roles", perm: ["users.manage"] },
      { href: "/settings", label: "Settings", perm: ["settings.manage"] },
      { href: "/settings/knowledge", label: "Company knowledge", perm: ["settings.manage"] },
      { href: "/audit", label: "Audit log", perm: ["audit.view"] },
    ],
  },
];

export function visibleNav(perms: readonly string[]) {
  const ok = (p: Permission[]) => p.some((x) => perms.includes(x));
  return NAV.filter((g) => ok(g.perm))
    .map((g) => ({ ...g, links: g.links?.filter((l) => ok(l.perm)) }))
    .filter((g) => g.href || (g.links && g.links.length));
}

/** Does `href` match the current path? "/" only matches exactly; other links also match their sub-pages. */
export function matches(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Resolves the ONE navigation item for the current route: an exact match wins, otherwise the longest
 * matching prefix (so /sales/communications selects "Communications", not "Sales overview").
 * When the same link exists in two groups (e.g. Approvals), the group the user navigated from wins,
 * otherwise the first group. Works on refresh, direct URLs and back/forward because it derives from the URL.
 */
export function resolveActive(nav: NavGroup[], pathname: string, preferGroup?: string | null) {
  let best: { group: string; href: string; score: number } | null = null;
  for (const g of nav) {
    const hrefs = g.href ? [g.href] : (g.links ?? []).map((l) => l.href);
    for (const href of hrefs) {
      if (!matches(pathname, href)) continue;
      const score = (pathname === href ? 10_000 : 0) + href.length + (g.key === preferGroup ? 0.5 : 0);
      if (!best || score > best.score) best = { group: g.key, href, score };
    }
  }
  return best ? { group: best.group, href: best.href } : null;
}

