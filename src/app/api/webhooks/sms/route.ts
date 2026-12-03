/**
 * Inbound SMS webhook for Twilio ("A message comes in" → POST {APP_URL}/api/webhooks/sms).
 * The X-Twilio-Signature header is validated with TWILIO_AUTH_TOKEN.
 */
import { NextResponse, type NextRequest } from "next/server";
import { verifyTwilioSignature } from "@/lib/comms/transports";
import { logExecution } from "@/lib/log";
import { recordInbound, respondToInbound } from "@/lib/sales/conversations";
import { appUrl, errorMessage } from "@/lib/util";

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const params: Record<string, string> = {};
  form.forEach((v, k) => (params[k] = String(v)));
  const url = `${appUrl()}/api/webhooks/sms`;
  if (!verifyTwilioSignature(url, params, req.headers.get("x-twilio-signature"))) return new NextResponse("Invalid signature", { status: 401 });

  try {
    if (params.From && params.Body) {
      const res = await recordInbound({ channel: "SMS", from: params.From, body: params.Body, externalId: params.MessageSid });
      if (!res.duplicate && !res.optedOut && res.messageId) await respondToInbound(res.messageId);
    }
  } catch (e) {
    await logExecution({ action: "webhook.sms", status: "FAILED", detail: errorMessage(e) });
  }
  return new NextResponse("<Response></Response>", { headers: { "content-type": "text/xml" } });
}
