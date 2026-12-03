import { asc } from "drizzle-orm";
import { saveUserAction } from "@/app/actions/settings";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { users } from "@/db/schema";
import { enforceRoute } from "@/lib/auth";
import { ROLE_DEFS } from "@/lib/rbac";
import { fmtDate } from "@/lib/util";

export default async function UsersPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const rows = await db.query.users.findMany({ orderBy: asc(users.createdAt), with: { userRoles: { with: { role: true } } } });
  const assignable = ROLE_DEFS.filter((r) => r.key !== "AGENT_SERVICE");
  return (
    <>
      <PageHeader title="Users & roles" sub="Role-based access is enforced on the server for every page and action" />
      <Flash sp={sp} />
      <div className="card">
        <h2>Roles</h2>
        <div className="grid g3">
          {ROLE_DEFS.map((r) => (
            <div key={r.key} className="rounded-xl border border-neutral-200 p-3">
              <b>{r.name}</b>
              <p className="small muted">{r.description}</p>
              <p className="small muted">{r.permissions.length} permissions</p>
            </div>
          ))}
        </div>
      </div>
      {rows.map((u) => {
        const has = new Set(u.userRoles.map((ur) => ur.role.key));
        return (
          <form key={u.id} action={saveUserAction} className="card">
            <input type="hidden" name="userId" value={u.id} />
            <div className="row between">
              <h2>{u.email}</h2>
              <span className="small muted">Last sign-in: {fmtDate(u.lastLoginAt)}</span>
            </div>
            <div className="grid g4">
              <Field label="Name"><input name="name" defaultValue={u.name} /></Field>
              <Field label="Phone"><input name="phone" defaultValue={u.phone} /></Field>
              <Field label="New password (optional)"><input name="password" type="password" placeholder="leave blank to keep" autoComplete="new-password" /></Field>
              <Field label="Status"><label className="check"><input type="checkbox" name="active" defaultChecked={u.active} /> Active</label></Field>
            </div>
            <label>Roles</label>
            <div className="row" style={{ marginBottom: 10 }}>
              {assignable.map((r) => (
                <label key={r.key} className="check"><input type="checkbox" name={`role:${r.key}`} defaultChecked={has.has(r.key)} /> {r.name}</label>
              ))}
            </div>
            <SubmitButton className="secondary small">Save user</SubmitButton>
          </form>
        );
      })}
      <form action={saveUserAction} className="card">
        <h2>Add user</h2>
        <div className="grid g4">
          <Field label="Email"><input name="email" type="email" required /></Field>
          <Field label="Name"><input name="name" /></Field>
          <Field label="Phone"><input name="phone" /></Field>
          <Field label="Password (10+ characters)"><input name="password" type="password" autoComplete="new-password" required /></Field>
        </div>
        <label>Roles</label>
        <div className="row" style={{ marginBottom: 10 }}>
          {assignable.map((r) => <label key={r.key} className="check"><input type="checkbox" name={`role:${r.key}`} defaultChecked={r.key === "TECHNICIAN"} /> {r.name}</label>)}
        </div>
        <input type="hidden" name="active" value="on" />
        <SubmitButton>Create user</SubmitButton>
      </form>
    </>
  );
}
