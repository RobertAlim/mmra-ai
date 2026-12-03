/**
 * Website chat API used by /chat-widget.js.
 *  POST { session, message, name? } → records the visitor message, returns the AI reply when auto-reply is enabled.
 *  GET  ?session=…&after=ISO       → messages for polling (staff replies).
 */
import { and, asc, eq, gt } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { clientContacts, leads, messages } from "@/db/schema";
import { getSetting } from "@/lib/settings";
import { recordInbound, respondToInbound } from "@/lib/sales/conversations";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

const recent = new Map<string, number[]>();
function rateLimited(key: string) {
  const now = Date.now();
  const hits = (recent.get(key) ?? []).filter((t) => now - t < 60_000);
  hits.push(now);
  recent.set(key, hits);
  return hits.length > 12;
}

export async function OPTIONS() {
  return new NextResponse(null, { headers: cors });
}

export async function POST(req: NextRequest) {
  const policy = (await getSetting("comms")).WEBSITE_CHAT;
  if (!policy.enabled) return NextResponse.json({ error: "Chat is offline" }, { status: 503, headers: cors });
  const body = (await req.json().catch(() => null)) as { session?: string; message?: string; name?: string } | null;
  const session = String(body?.session ?? "").slice(0, 64);
  const message = String(body?.message ?? "").trim().slice(0, 2000);
  if (!/^[a-zA-Z0-9-]{16,64}$/.test(session) || !message) return NextResponse.json({ error: "Invalid request" }, { status: 400, headers: cors });
  if (rateLimited(session) || rateLimited(req.headers.get("x-forwarded-for") ?? "ip")) return NextResponse.json({ error: "Too many messages" }, { status: 429, headers: cors });

  const res = await recordInbound({ channel: "WEBSITE_CHAT", from: session, body: message, name: body?.name?.slice(0, 80) });
  if (res.optedOut) return NextResponse.json({ reply: "Understood – we won't send you further messages here." }, { headers: cors });
  const reply = res.messageId ? await respondToInbound(res.messageId) : null;
  return NextResponse.json({ reply: reply ?? "Thanks! A member of our team will reply here shortly. You can also leave your email or mobile number." }, { headers: cors });
}

export async function GET(req: NextRequest) {
  const session = req.nextUrl.searchParams.get("session") ?? "";
  const after = new Date(req.nextUrl.searchParams.get("after") ?? 0);
  const contact = await db.query.clientContacts.findFirst({ where: eq(clientContacts.webChatSession, session) });
  if (!contact) return NextResponse.json({ messages: [] }, { headers: cors });
  const leadRows = await db.select({ id: leads.id }).from(leads).where(eq(leads.contactId, contact.id));
  const out = [];
  for (const l of leadRows) {
    const rows = await db.query.messages.findMany({
      where: and(eq(messages.leadId, l.id), eq(messages.channel, "WEBSITE_CHAT"), gt(messages.createdAt, Number.isNaN(after.getTime()) ? new Date(0) : after)),
      orderBy: asc(messages.createdAt),
    });
    out.push(...rows.filter((m) => m.direction === "INBOUND" || m.status === "SENT").map((m) => ({ at: m.createdAt.toISOString(), from: m.direction === "INBOUND" ? "you" : "mmra", text: m.body })));
  }
  return NextResponse.json({ messages: out }, { headers: cors });
}
