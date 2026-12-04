/**
 * Role-based access control.
 * Roles and permissions are stored in the database (roles, permissions, role_permissions, user_roles)
 * and synchronized from these definitions by `syncRbac()` (run by `npm run db:seed`).
 * All authorization happens on the server: pages via the route map below, actions via requirePermission().
 */
import { eq, inArray } from "drizzle-orm";
import type { DB } from "@/db";
import { permissions, rolePermissions, roles } from "@/db/schema";

export const PERMISSIONS = {
  "dashboard.view": "View the dashboard",
  "dashboard.financials": "See revenue, prices and quotation values on the dashboard",
  "leads.view": "View leads",
  "leads.manage": "Create and edit leads",
  "clients.view": "View clients",
  "clients.manage": "Create and edit clients",
  "projects.view": "View all projects",
  "projects.view_assigned": "View projects assigned to me",
  "projects.manage": "Create and edit projects",
  "projects.assign": "Assign technicians and sales staff to projects",
  "inspections.view": "View all site inspections",
  "inspections.edit_assigned": "Create and edit my assigned inspections",
  "inspections.manage": "Manage all inspection records",
  "inspections.validate": "Return or validate inspections",
  "technical.view": "View technical reports and BOMs",
  "technical.validate": "Validate technical recommendations and BOMs",
  "pricing.view": "View item, supplier and cost prices",
  "pricing.manage": "Manage items, prices and markup rules",
  "suppliers.manage": "Manage suppliers and supplier prices",
  "quotations.view": "View quotations",
  "quotations.manage": "Prepare draft quotations",
  "proposals.view": "View proposals",
  "proposals.manage": "Prepare draft proposals",
  "approvals.view": "View the approval dashboard",
  "approvals.decide": "Decide operational approvals (outbound messages, campaigns)",
  "approvals.decide_financial": "Decide financial & contractual approvals (quotations, discounts, proposals, deals, projects)",
  "communications.view": "View customer communications",
  "communications.send": "Send customer messages",
  "campaigns.manage": "Manage marketing campaigns",
  "agents.view": "View AI agents and activity",
  "agents.manage": "Configure AI agents",
  "agents.run": "Run AI agents on demand",
  "ai_costs.view": "View AI usage and costs",
  "reports.view": "View reports and analytics",
  "audit.view": "View audit and execution logs",
  "tasks.view": "View tasks",
  "tasks.manage": "Create and update tasks",
  "users.manage": "Manage users and roles",
  "settings.manage": "Manage system settings",
  "agent_service.execute": "Execute authorized AI workflows (service account)",
} as const;
export type Permission = keyof typeof PERMISSIONS;
const ALL = Object.keys(PERMISSIONS) as Permission[];

export const ROLE_DEFS: { key: string; name: string; rank: number; description: string; permissions: Permission[] }[] = [
  {
    key: "OWNER",
    name: "Super Admin / Owner",
    rank: 100,
    description: "Full system access; approves quotations, proposals, discounts and commitments.",
    permissions: ALL.filter((p) => p !== "agent_service.execute"),
  },
  {
    key: "ADMIN",
    name: "Admin",
    rank: 80,
    description: "Manages assigned business operations, projects and inspection records.",
    permissions: [
      "dashboard.view", "dashboard.financials", "leads.view", "leads.manage", "clients.view", "clients.manage",
      "projects.view", "projects.manage", "projects.assign", "inspections.view", "inspections.manage",
      "technical.view", "pricing.view", "quotations.view", "quotations.manage", "proposals.view", "proposals.manage",
      "approvals.view", "approvals.decide", "communications.view", "communications.send", "campaigns.manage",
      "agents.view", "agents.run", "reports.view", "tasks.view", "tasks.manage",
    ],
  },
  {
    key: "TECHNICAL_SUPERVISOR",
    name: "Technical Supervisor",
    rank: 60,
    description: "Reviews inspections, validates technical recommendations and BOMs.",
    permissions: [
      "dashboard.view", "clients.view", "projects.view", "projects.assign", "inspections.view", "inspections.manage",
      "inspections.validate", "technical.view", "technical.validate", "agents.view", "tasks.view", "tasks.manage",
    ],
  },
  {
    key: "SALES",
    name: "Sales",
    rank: 50,
    description: "Manages leads and client requirements; prepares client communications.",
    permissions: [
      "dashboard.view", "leads.view", "leads.manage", "clients.view", "clients.manage", "projects.view", "projects.manage",
      "quotations.view", "proposals.view", "communications.view", "communications.send", "campaigns.manage",
      "tasks.view", "tasks.manage",
    ],
  },
  {
    key: "TECHNICIAN",
    name: "Technician",
    rank: 30,
    description: "Performs assigned site inspections. No access to pricing.",
    permissions: ["dashboard.view", "projects.view_assigned", "inspections.edit_assigned", "tasks.view"],
  },
  {
    key: "AGENT_SERVICE",
    name: "Agent Service",
    rank: 10,
    description: "Service identity for AI workflows. Cannot decide approvals.",
    permissions: ["agent_service.execute", "projects.view", "leads.view", "clients.view", "inspections.view", "technical.view", "tasks.view"],
  },
];
export const ROLE_KEYS = ROLE_DEFS.map((r) => r.key);
export const ROLE_NAME: Record<string, string> = Object.fromEntries(ROLE_DEFS.map((r) => [r.key, r.name]));

/** Page access: first matching prefix wins (longest prefixes first). `any` = one of the permissions. */
export const ROUTE_PERMISSIONS: { prefix: string; any: Permission[] }[] = [
  { prefix: "/settings/users", any: ["users.manage"] },
  { prefix: "/settings", any: ["settings.manage"] },
  { prefix: "/workforce/costs", any: ["ai_costs.view"] },
  { prefix: "/workforce", any: ["agents.view"] },
  { prefix: "/logs", any: ["audit.view"] },
  { prefix: "/audit", any: ["audit.view"] },
  { prefix: "/approvals", any: ["approvals.view"] },
  { prefix: "/cctv/catalog", any: ["pricing.view"] },
  { prefix: "/pricing", any: ["pricing.view"] },
  { prefix: "/projects", any: ["projects.view", "projects.view_assigned"] },
  { prefix: "/cctv/projects", any: ["projects.view", "projects.view_assigned"] },
  { prefix: "/inspections", any: ["inspections.view", "inspections.edit_assigned"] },
  { prefix: "/technical", any: ["technical.view"] },
  { prefix: "/quotations", any: ["quotations.view"] },
  { prefix: "/sales/proposals", any: ["quotations.view"] },
  { prefix: "/sales/approvals", any: ["approvals.view"] },
  { prefix: "/sales/analytics", any: ["reports.view"] },
  { prefix: "/sales/handoffs", any: ["approvals.view"] },
  { prefix: "/sales/campaigns", any: ["campaigns.manage"] },
  { prefix: "/sales/communications", any: ["communications.view"] },
  { prefix: "/sales", any: ["leads.view"] },
  { prefix: "/clients", any: ["clients.view"] },
  { prefix: "/reports", any: ["reports.view"] },
  { prefix: "/tasks", any: ["tasks.view"] },
  { prefix: "/search", any: ["dashboard.view"] },
  { prefix: "/", any: ["dashboard.view"] },
];

export function routePermission(pathname: string) {
  return ROUTE_PERMISSIONS.find((r) => (r.prefix === "/" ? pathname === "/" : pathname === r.prefix || pathname.startsWith(`${r.prefix}/`)));
}

export function canAccessRoute(perms: readonly string[], pathname: string) {
  const rule = routePermission(pathname);
  if (!rule) return perms.length > 0;
  return rule.any.some((p) => perms.includes(p));
}

/** Idempotently writes ROLE_DEFS/PERMISSIONS into the database. */
export async function syncRbac(db: DB) {
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    await db.insert(permissions).values({ key, description }).onConflictDoUpdate({ target: permissions.key, set: { description } });
  }
  const permRows = await db.select().from(permissions);
  const permId = new Map(permRows.map((p) => [p.key, p.id]));
  for (const r of ROLE_DEFS) {
    const [role] = await db
      .insert(roles)
      .values({ key: r.key, name: r.name, rank: r.rank, description: r.description })
      .onConflictDoUpdate({ target: roles.key, set: { name: r.name, rank: r.rank, description: r.description } })
      .returning();
    await db.delete(rolePermissions).where(eq(rolePermissions.roleId, role.id));
    const ids = r.permissions.map((p) => permId.get(p)).filter((x): x is string => !!x);
    if (ids.length) await db.insert(rolePermissions).values(ids.map((permissionId) => ({ roleId: role.id, permissionId })));
  }
  // Remove permissions that no longer exist in code.
  const stale = permRows.filter((p) => !(p.key in PERMISSIONS)).map((p) => p.id);
  if (stale.length) await db.delete(permissions).where(inArray(permissions.id, stale));
}
