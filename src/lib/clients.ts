/**
 * Client & contact management (Phase 2).
 * Clients and contacts are soft-deleted (archived) and can be restored. Every change is audited and
 * written to the client's activity history.
 */
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { clientActivities, clientContacts, clients, leads, projects } from "@/db/schema";
import { audit } from "./security";
import { normalizeEmail, normalizePhone } from "./util";

export type Actor = { type: "USER" | "AGENT" | "SYSTEM"; id?: string | null; label: string };

export interface ClientInput {
  name: string;
  establishmentType?: string;
  industry?: string;
  phone?: string;
  email?: string;
  website?: string;
  address?: string;
  city?: string;
  tin?: string;
  size?: string;
  notes?: string;
}

export interface ContactInput {
  fullName: string;
  position?: string;
  email?: string;
  phone?: string;
  notes?: string;
  isPrimary?: boolean;
}

function clean(input: ClientInput) {
  const name = input.name.trim();
  if (!name) throw new Error("Client name is required");
  if (name.length > 200) throw new Error("Client name is too long");
  const email = input.email?.trim() ? normalizeEmail(input.email) : "";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Client email is not valid");
  return {
    name,
    establishmentType: input.establishmentType?.trim() ?? "",
    industry: input.industry?.trim() ?? "",
    phone: input.phone?.trim() ? normalizePhone(input.phone) : "",
    email,
    website: input.website?.trim() ?? "",
    address: input.address?.trim() ?? "",
    city: input.city?.trim() ?? "",
    tin: input.tin?.trim() ?? "",
    size: input.size?.trim() ?? "",
    notes: input.notes?.trim() ?? "",
  };
}

export async function logClientActivity(clientId: string, type: string, content: string, actor: Actor) {
  await db.insert(clientActivities).values({ clientId, type, content, actorType: actor.type, actorId: actor.id ?? null, actorLabel: actor.label });
}

/** Active client with the same name (case-insensitive), used to prevent duplicates. */
export async function findClientByName(name: string, excludeId?: string) {
  return db.query.clients.findFirst({
    where: and(sql`lower(${clients.name}) = lower(${name.trim()})`, isNull(clients.deletedAt), excludeId ? ne(clients.id, excludeId) : undefined),
  });
}

export async function createClient(input: ClientInput, actor: Actor, contact?: ContactInput) {
  const values = clean(input);
  const dup = await findClientByName(values.name);
  if (dup) throw new Error(`A client named "${dup.name}" already exists`);
  const [c] = await db.insert(clients).values(values).returning();
  await logClientActivity(c.id, "SYSTEM", "Client created", actor);
  await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "client.create", entityType: "client", entityId: c.id, detail: { name: c.name } });
  if (contact?.fullName?.trim()) await addContact(c.id, { ...contact, isPrimary: true }, actor);
  return c;
}

export async function updateClient(clientId: string, input: ClientInput, actor: Actor) {
  const values = clean(input);
  const before = await db.query.clients.findFirst({ where: eq(clients.id, clientId) });
  if (!before || before.deletedAt) throw new Error("Client not found");
  const dup = await findClientByName(values.name, clientId);
  if (dup) throw new Error(`Another client is already named "${dup.name}"`);
  const [c] = await db.update(clients).set(values).where(eq(clients.id, clientId)).returning();
  const changed = (Object.keys(values) as (keyof typeof values)[]).filter((k) => before[k] !== values[k]);
  if (changed.length) {
    await logClientActivity(clientId, "SYSTEM", `Details updated: ${changed.join(", ")}`, actor);
    await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "client.update", entityType: "client", entityId: clientId, detail: { changed } });
  }
  return c;
}

const ACTIVE_PROJECT = ["AWAITING_AUTHORIZATION", "IN_PROGRESS"];

export async function archiveClient(clientId: string, actor: Actor, reason: string) {
  const c = await db.query.clients.findFirst({ where: eq(clients.id, clientId) });
  if (!c || c.deletedAt) throw new Error("Client not found");
  const [{ n }] = await db
    .select({ n: count() })
    .from(projects)
    .where(and(eq(projects.clientId, clientId), isNull(projects.deletedAt), inArray(projects.status, ACTIVE_PROJECT)));
  if (n > 0) throw new Error("This client has authorized or in-progress projects and cannot be archived");
  await db.update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, clientId));
  await logClientActivity(clientId, "SYSTEM", `Client archived${reason ? `: ${reason}` : ""}`, actor);
  await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "client.archive", entityType: "client", entityId: clientId, detail: { reason } });
}

export async function restoreClient(clientId: string, actor: Actor) {
  const c = await db.query.clients.findFirst({ where: eq(clients.id, clientId) });
  if (!c || !c.deletedAt) throw new Error("Client is not archived");
  const dup = await findClientByName(c.name, clientId);
  if (dup) throw new Error(`An active client named "${dup.name}" exists – rename one before restoring`);
  await db.update(clients).set({ deletedAt: null }).where(eq(clients.id, clientId));
  await logClientActivity(clientId, "SYSTEM", "Client restored", actor);
  await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "client.restore", entityType: "client", entityId: clientId });
}

// ── Contacts ──

function cleanContact(input: ContactInput) {
  const fullName = input.fullName.trim();
  if (!fullName) throw new Error("Contact name is required");
  const email = input.email?.trim() ? normalizeEmail(input.email) : "";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Contact email is not valid");
  return { fullName, position: input.position?.trim() ?? "", email, phone: input.phone?.trim() ? normalizePhone(input.phone) : "", notes: input.notes?.trim() ?? "" };
}

/** Makes one contact the client's primary contact (exactly one primary per client). */
export async function setPrimaryContact(clientId: string, contactId: string) {
  await db.transaction(async (tx) => {
    await tx.update(clientContacts).set({ isPrimary: false }).where(eq(clientContacts.clientId, clientId));
    await tx.update(clientContacts).set({ isPrimary: true }).where(and(eq(clientContacts.id, contactId), eq(clientContacts.clientId, clientId)));
  });
}

export async function addContact(clientId: string, input: ContactInput, actor: Actor) {
  const values = cleanContact(input);
  const client = await db.query.clients.findFirst({ where: eq(clients.id, clientId) });
  if (!client || client.deletedAt) throw new Error("Client not found");
  if (values.email) {
    const dup = await db.query.clientContacts.findFirst({ where: and(eq(clientContacts.clientId, clientId), eq(clientContacts.email, values.email), isNull(clientContacts.deletedAt)) });
    if (dup) throw new Error(`${dup.fullName} already uses ${values.email}`);
  }
  const existing = await db.select({ n: count() }).from(clientContacts).where(and(eq(clientContacts.clientId, clientId), isNull(clientContacts.deletedAt)));
  const [c] = await db.insert(clientContacts).values({ ...values, clientId }).returning();
  if (input.isPrimary || existing[0].n === 0) await setPrimaryContact(clientId, c.id);
  await logClientActivity(clientId, "SYSTEM", `Contact added: ${c.fullName}${c.position ? ` (${c.position})` : ""}`, actor);
  await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "contact.create", entityType: "contact", entityId: c.id });
  return c;
}

export async function updateContact(contactId: string, input: ContactInput, actor: Actor) {
  const values = cleanContact(input);
  const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.id, contactId) });
  if (!c || c.deletedAt || !c.clientId) throw new Error("Contact not found");
  await db.update(clientContacts).set(values).where(eq(clientContacts.id, contactId));
  if (input.isPrimary) await setPrimaryContact(c.clientId, contactId);
  await logClientActivity(c.clientId, "SYSTEM", `Contact updated: ${values.fullName}`, actor);
  await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "contact.update", entityType: "contact", entityId: contactId });
}

export async function archiveContact(contactId: string, actor: Actor) {
  const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.id, contactId) });
  if (!c || c.deletedAt || !c.clientId) throw new Error("Contact not found");
  await db.update(clientContacts).set({ deletedAt: new Date(), isPrimary: false }).where(eq(clientContacts.id, contactId));
  if (c.isPrimary) {
    const next = await db.query.clientContacts.findFirst({ where: and(eq(clientContacts.clientId, c.clientId), isNull(clientContacts.deletedAt)), orderBy: asc(clientContacts.createdAt) });
    if (next) await setPrimaryContact(c.clientId, next.id);
  }
  await logClientActivity(c.clientId, "SYSTEM", `Contact archived: ${c.fullName}`, actor);
  await audit({ actorType: actor.type, actorId: actor.id, actorLabel: actor.label, action: "contact.archive", entityType: "contact", entityId: contactId });
}

export async function restoreContact(contactId: string, actor: Actor) {
  const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.id, contactId) });
  if (!c || !c.deletedAt || !c.clientId) throw new Error("Contact is not archived");
  await db.update(clientContacts).set({ deletedAt: null }).where(eq(clientContacts.id, contactId));
  await logClientActivity(c.clientId, "SYSTEM", `Contact restored: ${c.fullName}`, actor);
}

// ── Queries ──

export async function listClients(opts: { q?: string; establishmentType?: string; city?: string; archived?: boolean } = {}) {
  const conds: SQL[] = [opts.archived ? isNotNull(clients.deletedAt) : isNull(clients.deletedAt)];
  if (opts.q) {
    const q = `%${opts.q}%`;
    conds.push(or(ilike(clients.name, q), ilike(clients.city, q), ilike(clients.email, q), ilike(clients.phone, q))!);
  }
  if (opts.establishmentType) conds.push(eq(clients.establishmentType, opts.establishmentType));
  if (opts.city) conds.push(ilike(clients.city, opts.city));
  const rows = await db.query.clients.findMany({ where: and(...conds), orderBy: asc(clients.name), limit: 500 });
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [projCounts, leadCounts, primaries] = await Promise.all([
    db
      .select({ clientId: projects.clientId, total: count(), open: sql<number>`sum(case when ${projects.status} not in ('COMPLETED','CANCELLED') then 1 else 0 end)`.mapWith(Number) })
      .from(projects)
      .where(and(inArray(projects.clientId, ids), isNull(projects.deletedAt)))
      .groupBy(projects.clientId),
    db.select({ clientId: leads.clientId, total: count() }).from(leads).where(and(inArray(leads.clientId, ids), isNull(leads.deletedAt))).groupBy(leads.clientId),
    db.query.clientContacts.findMany({ where: and(inArray(clientContacts.clientId, ids), eq(clientContacts.isPrimary, true), isNull(clientContacts.deletedAt)) }),
  ]);
  return rows.map((c) => ({
    ...c,
    projects: projCounts.find((p) => p.clientId === c.id)?.total ?? 0,
    openProjects: projCounts.find((p) => p.clientId === c.id)?.open ?? 0,
    leads: leadCounts.find((l) => l.clientId === c.id)?.total ?? 0,
    primaryContact: primaries.find((p) => p.clientId === c.id) ?? null,
  }));
}

export async function getClientFull(clientId: string) {
  const c = await db.query.clients.findFirst({ where: eq(clients.id, clientId) });
  if (!c) return null;
  const [contacts, clientLeads, clientProjects, activity] = await Promise.all([
    db.query.clientContacts.findMany({ where: eq(clientContacts.clientId, clientId), orderBy: [desc(clientContacts.isPrimary), asc(clientContacts.fullName)] }),
    db.query.leads.findMany({ where: and(eq(leads.clientId, clientId), isNull(leads.deletedAt)), orderBy: desc(leads.createdAt) }),
    db.query.projects.findMany({ where: and(eq(projects.clientId, clientId), isNull(projects.deletedAt)), orderBy: desc(projects.updatedAt) }),
    db.query.clientActivities.findMany({ where: eq(clientActivities.clientId, clientId), orderBy: desc(clientActivities.createdAt), limit: 100 }),
  ]);
  return { ...c, contacts, leads: clientLeads, projects: clientProjects, activity };
}

export async function cities() {
  const rows = await db.selectDistinct({ city: clients.city }).from(clients).where(and(isNull(clients.deletedAt), ne(clients.city, ""))).orderBy(asc(clients.city));
  return rows.map((r) => r.city);
}
