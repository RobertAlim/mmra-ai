import assert from "node:assert/strict";
import { test } from "node:test";
import { canAccessRoute, ROLE_DEFS } from "../src/lib/rbac";

const perms = (key: string) => ROLE_DEFS.find((r) => r.key === key)!.permissions as string[];

test("technicians cannot see pricing or financial modules", () => {
  const t = perms("TECHNICIAN");
  for (const p of ["pricing.view", "quotations.view", "dashboard.financials", "approvals.view", "reports.view"]) assert.ok(!t.includes(p), p);
  for (const route of ["/cctv/catalog", "/pricing/suppliers", "/sales/proposals", "/sales/analytics", "/approvals", "/sales/leads", "/settings"]) {
    assert.equal(canAccessRoute(t, route), false, route);
  }
  for (const route of ["/", "/projects", "/projects/abc", "/inspections", "/tasks"]) assert.equal(canAccessRoute(t, route), true, route);
});

test("only the owner decides financial approvals", () => {
  for (const r of ROLE_DEFS) {
    assert.equal(r.permissions.includes("approvals.decide_financial"), r.key === "OWNER", r.key);
  }
});

test("only the owner manages pricing and users", () => {
  for (const r of ROLE_DEFS.filter((x) => x.key !== "OWNER")) {
    assert.ok(!r.permissions.includes("pricing.manage"), r.key);
    assert.ok(!r.permissions.includes("users.manage"), r.key);
  }
});

test("the agent service role cannot decide any approval", () => {
  const a = perms("AGENT_SERVICE");
  assert.ok(!a.includes("approvals.decide") && !a.includes("approvals.decide_financial"));
});

test("technical supervisor can validate but not price", () => {
  const s = perms("TECHNICAL_SUPERVISOR");
  assert.ok(s.includes("technical.validate") && s.includes("inspections.validate"));
  assert.ok(!s.includes("pricing.view"));
});
