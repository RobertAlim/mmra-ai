/** Sidebar active state: exactly one item is selected for any route. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NAV, resolveActive } from "../src/components/shell/nav";

const r = (path: string, prefer?: string) => resolveActive(NAV, path, prefer);

test("one selected item: exact match beats parent prefixes", () => {
  assert.deepEqual(r("/"), { group: "dashboard", href: "/" });
  assert.deepEqual(r("/sales/communications"), { group: "leads", href: "/sales/communications" });
  assert.deepEqual(r("/sales"), { group: "leads", href: "/sales" });
  assert.deepEqual(r("/inspections/new"), { group: "inspections", href: "/inspections/new" });
  assert.deepEqual(r("/settings/users"), { group: "admin", href: "/settings/users" });
  assert.deepEqual(r("/proposals/templates"), { group: "proposals", href: "/proposals/templates" });
  assert.deepEqual(r("/workforce/costs"), { group: "agents", href: "/workforce/costs" });
});

test("detail pages select their nearest list link", () => {
  assert.deepEqual(r("/inspections/3f1c0000-0000-0000-0000-000000000000"), { group: "inspections", href: "/inspections" });
  assert.deepEqual(r("/proposals/templates/new"), { group: "proposals", href: "/proposals/templates" });
  assert.deepEqual(r("/sales/leads/abc"), { group: "leads", href: "/sales/leads" });
  assert.deepEqual(r("/settings/knowledge/x"), { group: "admin", href: "/settings/knowledge" });
  assert.equal(r("/login"), null);
  assert.equal(r("/sales-report"), null); // no false prefix match
});

test("a link listed in two groups is selected in one group only", () => {
  assert.deepEqual(r("/approvals"), { group: "quotations", href: "/approvals" });
  assert.deepEqual(r("/approvals", "admin"), { group: "admin", href: "/approvals" });
  assert.deepEqual(r("/approvals/123", "admin"), { group: "admin", href: "/approvals" });
});
