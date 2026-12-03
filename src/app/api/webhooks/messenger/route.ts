/**
 * Facebook Messenger webhook (Page subscription: messages).
 *  GET  – verification handshake (hub.verify_token must equal FB_VERIFY_TOKEN)
 *  POST – incoming messages, signature-checked with FB_APP_SECRET
 */
import { NextResponse, type NextRequest } from "next/server";
import { fetchMessengerProfile, verifyFacebookSignature } from "@/lib/comms/transports";
import { logExecution } from "@/lib/log";
import { recordInbound, respondToInbound } from "@/lib/sales/conversations";
import { errorMessage } from "@/lib/util";

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  if (p.get("hub.mode") === "subscribe" && p.get("hub.verify_token") === process.env.FB_VERIFY_TOKEN && process.env.FB_VERIFY_TOKEN) {
    return new NextResponse(p.get("hub.challenge") ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

type MessengerEvent = { sender?: { id: string }; message?: { mid: string; text?: string; is_echo?: boolean } };

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!verifyFacebookSignature(raw, req.headers.get("x-hub-signature-256"))) return new NextResponse("Invalid signature", { status: 401 });
  const body = JSON.parse(raw) as { object?: string; entry?: { messaging?: MessengerEvent[] }[] };
  if (body.object !== "page") return NextResponse.json({ ok: true });

  for (const entry of body.entry ?? []) {
    for (const ev of entry.messaging ?? []) {
      if (!ev.sender?.id || !ev.message?.text || ev.message.is_echo) continue;
      try {
        const name = await fetchMessengerProfile(ev.sender.id);
        const res = await recordInbound({ channel: "MESSENGER", from: ev.sender.id, body: ev.message.text, externalId: ev.message.mid, name: name ?? undefined });
        if (!res.duplicate && !res.optedOut && res.messageId) await respondToInbound(res.messageId);
      } catch (e) {
        await logExecution({ action: "webhook.messenger", status: "FAILED", detail: errorMessage(e) });
      }
    }
  }
  return NextResponse.json({ ok: true });
}
