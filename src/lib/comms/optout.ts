import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { clientContacts, followUps, leads, optOuts } from "@/db/schema";
import { addActivity, logExecution } from "@/lib/log";
import { appUrl, normalizeEmail, normalizePhone, sign, verifySignature } from "@/lib/util";

export function normalizeAddress(channel: string, address: string) {
  if (channel === "EMAIL") return normalizeEmail(address);
  if (channel === "SMS") return normalizePhone(address);
  return address.trim();
}

export async function isOptedOut(channel: string, address: string) {
  if (!address) return false;
  const addr = normalizeAddress(channel, address);
  const row = await db.query.optOuts.findFirst({
    where: and(inArray(optOuts.channel, [channel, "ALL"]), eq(optOuts.address, addr)),
  });
  return !!row;
}

export async function recordOptOut(input: {
  channel: string;
  address: string;
  source: "KEYWORD" | "UNSUBSCRIBE_LINK" | "MANUAL" | "CUSTOMER_REQUEST";
  reason?: string;
  leadId?: string | null;
  allChannelsForLead?: boolean;
}) {
  const addr = normalizeAddress(input.channel, input.address);
  if (addr) {
    await db
      .insert(optOuts)
      .values({ channel: input.channel, address: addr, source: input.source, reason: input.reason ?? "" })
      .onConflictDoNothing();
  }
  if (input.leadId) {
    if (input.allChannelsForLead) {
      await db.update(leads).set({ doNotContact: true }).where(eq(leads.id, input.leadId));
    }
    await cancelAutomatedFollowUps(input.leadId, `Opt-out (${input.channel})`);
    await addActivity(input.leadId, "SYSTEM", `Opt-out recorded on ${input.channel} via ${input.source}${input.reason ? `: ${input.reason}` : ""}`);
  }
  await logExecution({ action: "optout.recorded", status: "SUCCESS", detail: `${input.channel} ${addr} (${input.source})`, entityType: "lead", entityId: input.leadId ?? undefined });
}

export async function cancelAutomatedFollowUps(leadId: string, reason: string) {
  await db
    .update(followUps)
    .set({ status: "CANCELLED", outcome: reason })
    .where(and(eq(followUps.leadId, leadId), eq(followUps.status, "PENDING")));
  await db.update(leads).set({ nextFollowUpAt: null }).where(eq(leads.id, leadId));
}

const OPT_OUT_PATTERNS = [
  /^\s*(stop|stopall|unsubscribe|cancel|end|quit|optout|opt out|opt-out)\s*[.!]*\s*$/i,
  /\b(unsubscribe me|remove me from (your|the) list|do not (contact|message|text|email) me|don'?t (contact|message|text|email) me( again)?|stop (messaging|texting|emailing|contacting) me)\b/i,
  /\b(huwag n(a|yo) (akong|po akong) (i-?text|i-?message|kontakin|tawagan))\b/i,
];

/** Deterministic keyword detection (no AI needed). */
export function isOptOutRequest(text: string) {
  return OPT_OUT_PATTERNS.some((re) => re.test(text));
}

export function unsubscribeUrl(email: string, leadId?: string | null) {
  const value = `${normalizeEmail(email)}|${leadId ?? ""}`;
  const token = Buffer.from(value).toString("base64url");
  return `${appUrl()}/unsubscribe?t=${token}&s=${sign(value)}`;
}

export function parseUnsubscribeToken(t: string, s: string) {
  try {
    const value = Buffer.from(t, "base64url").toString("utf8");
    if (!verifySignature(value, s)) return null;
    const [email, leadId] = value.split("|");
    return { email, leadId: leadId || null };
  } catch {
    return null;
  }
}

/** False when the lead is do-not-contact or every address it has is opted out (skip AI work on it). */
export async function leadReachable(lead: { doNotContact: boolean; contactId: string | null }) {
  if (lead.doNotContact) return false;
  if (!lead.contactId) return true;
  const c = await db.query.clientContacts.findFirst({ where: eq(clientContacts.id, lead.contactId) });
  if (!c) return true;
  const addrs: [string, string | null][] = [["EMAIL", c.email], ["SMS", c.phone], ["MESSENGER", c.messengerPsid], ["WEBSITE_CHAT", c.webChatSession]];
  const present = addrs.filter(([, a]) => !!a);
  if (present.length === 0) return true;
  for (const [ch, a] of present) if (!(await isOptedOut(ch, a!))) return true;
  return false;
}
