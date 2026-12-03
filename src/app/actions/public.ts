"use server";
import { redirect } from "next/navigation";
import { parseUnsubscribeToken, recordOptOut } from "@/lib/comms/optout";
import { respondToInbound, recordInbound } from "@/lib/sales/conversations";
import { logExecution } from "@/lib/log";
import { errorMessage } from "@/lib/util";

/** Public website inquiry form. */
export async function submitInquiryAction(fd: FormData) {
  const s = (k: string) => String(fd.get(k) ?? "").trim();
  const code = s("c");
  const back = `/inquiry${code ? `?c=${encodeURIComponent(code)}&` : "?"}`;
  if (s("website_url")) redirect(`${back}sent=1`); // honeypot – silently drop bots
  const name = s("name");
  const email = s("email");
  const phone = s("phone");
  const message = s("message");
  if (!name || (!email && !phone) || message.length < 5) redirect(`${back}error=${encodeURIComponent("Please enter your name, an email or phone number, and a message.")}`);
  let ok = true;
  try {
    const consent = fd.get("consent") === "on" ? `Inquiry form consent checkbox ticked on ${new Date().toISOString()}` : undefined;
    const res = await recordInbound({
      channel: email ? "EMAIL" : "SMS",
      from: email || phone,
      name,
      email,
      phone,
      companyName: s("company"),
      subject: `Website inquiry${s("propertyType") ? ` – ${s("propertyType")}` : ""}`,
      body: `${message}${s("propertyType") ? `\n\nProperty type: ${s("propertyType")}` : ""}${s("cameras") ? `\nApprox. cameras: ${s("cameras")}` : ""}${s("location") ? `\nLocation: ${s("location")}` : ""}`,
      campaignCode: code || undefined,
      consentText: consent,
      sourceOverride: "WEBSITE",
    });
    if (res.messageId && !res.optedOut) await respondToInbound(res.messageId);
  } catch (e) {
    ok = false;
    await logExecution({ action: "public.inquiry", status: "FAILED", detail: errorMessage(e) });
  }
  redirect(ok ? `${back}sent=1` : `${back}error=${encodeURIComponent("Sorry, something went wrong. Please call or email us directly.")}`);
}

export async function confirmUnsubscribeAction(fd: FormData) {
  const t = String(fd.get("t") ?? "");
  const sig = String(fd.get("s") ?? "");
  const parsed = parseUnsubscribeToken(t, sig);
  if (!parsed) redirect("/unsubscribe?invalid=1");
  await recordOptOut({ channel: "EMAIL", address: parsed.email, source: "UNSUBSCRIBE_LINK", leadId: parsed.leadId });
  redirect("/unsubscribe?done=1");
}
