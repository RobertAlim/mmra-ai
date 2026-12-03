"use server";
import { requirePermission } from "@/lib/auth";
import {
  addContact,
  archiveClient,
  archiveContact,
  createClient,
  logClientActivity,
  restoreClient,
  restoreContact,
  setPrimaryContact,
  updateClient,
  updateContact,
  type ClientInput,
  type ContactInput,
} from "@/lib/clients";
import { bool, run, str } from "./helpers";

const clientFields = (fd: FormData): ClientInput => ({
  name: str(fd, "name"),
  establishmentType: str(fd, "establishmentType"),
  industry: str(fd, "industry"),
  phone: str(fd, "phone"),
  email: str(fd, "email"),
  website: str(fd, "website"),
  address: str(fd, "address"),
  city: str(fd, "city"),
  tin: str(fd, "tin"),
  size: str(fd, "size"),
  notes: str(fd, "notes"),
});
const contactFields = (fd: FormData, prefix = ""): ContactInput => ({
  fullName: str(fd, `${prefix}fullName`),
  position: str(fd, `${prefix}position`),
  email: str(fd, `${prefix}email`),
  phone: str(fd, `${prefix}phone`),
  notes: str(fd, `${prefix}notes`),
  isPrimary: bool(fd, `${prefix}isPrimary`),
});
const actorOf = (u: { id: string; email: string }) => ({ type: "USER" as const, id: u.id, label: u.email });

export async function createClientAction(fd: FormData) {
  const user = await requirePermission("clients.manage");
  let id = "";
  await run(
    "/clients/new",
    async () => {
      const contact = contactFields(fd, "contact_");
      const c = await createClient(clientFields(fd), actorOf(user), contact.fullName ? contact : undefined);
      id = c.id;
    },
    () => `/clients/${id}?ok=Client%20created`,
  );
}

export async function updateClientAction(fd: FormData) {
  const user = await requirePermission("clients.manage");
  const id = str(fd, "clientId");
  await run(`/clients/${id}`, async () => {
    await updateClient(id, clientFields(fd), actorOf(user));
    return "Client updated";
  });
}

export async function archiveClientAction(fd: FormData) {
  const user = await requirePermission("clients.manage");
  const id = str(fd, "clientId");
  await run(`/clients/${id}`, async () => {
    await archiveClient(id, actorOf(user), str(fd, "reason"));
    return "Client archived";
  });
}

export async function restoreClientAction(fd: FormData) {
  const user = await requirePermission("clients.manage");
  const id = str(fd, "clientId");
  await run(`/clients/${id}`, async () => {
    await restoreClient(id, actorOf(user));
    return "Client restored";
  });
}

export async function addContactAction(fd: FormData) {
  const user = await requirePermission("clients.manage");
  const id = str(fd, "clientId");
  await run(`/clients/${id}`, async () => {
    await addContact(id, contactFields(fd), actorOf(user));
    return "Contact added";
  });
}

export async function updateContactAction(fd: FormData) {
  const user = await requirePermission("clients.manage");
  const clientId = str(fd, "clientId");
  await run(`/clients/${clientId}`, async () => {
    await updateContact(str(fd, "contactId"), contactFields(fd), actorOf(user));
    return "Contact updated";
  });
}

export async function contactStateAction(fd: FormData) {
  const user = await requirePermission("clients.manage");
  const clientId = str(fd, "clientId");
  const contactId = str(fd, "contactId");
  await run(`/clients/${clientId}`, async () => {
    const op = str(fd, "op");
    if (op === "primary") await setPrimaryContact(clientId, contactId);
    else if (op === "archive") await archiveContact(contactId, actorOf(user));
    else if (op === "restore") await restoreContact(contactId, actorOf(user));
    else throw new Error("Unknown action");
    return op === "primary" ? "Primary contact set" : op === "archive" ? "Contact archived" : "Contact restored";
  });
}

export async function addClientNoteAction(fd: FormData) {
  const user = await requirePermission("clients.view");
  const id = str(fd, "clientId");
  await run(`/clients/${id}`, async () => {
    const type = ["NOTE", "CALL", "MEETING", "EMAIL"].includes(str(fd, "type")) ? str(fd, "type") : "NOTE";
    if (!str(fd, "content")) throw new Error("Write something first");
    await logClientActivity(id, type, str(fd, "content").slice(0, 4000), actorOf(user));
    return "Added to client history";
  });
}
