/**
 * Real channel transports. Each one only works when its credentials are configured in .env.
 * Nothing here simulates delivery: if a transport isn't configured, sending fails with a clear error.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";

export type Channel = "EMAIL" | "SMS" | "MESSENGER" | "WEBSITE_CHAT";

export function transportStatus(): Record<Channel, { configured: boolean; detail: string }> {
  const sms = process.env.SMS_PROVIDER;
  return {
    EMAIL: emailStatus(),
    SMS: {
      configured:
        (sms === "twilio" && !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER)) ||
        (sms === "semaphore" && !!process.env.SEMAPHORE_API_KEY),
      detail: sms ? `Provider: ${sms}` : "SMS_PROVIDER not set",
    },
    MESSENGER: {
      configured: !!(process.env.FB_PAGE_ACCESS_TOKEN && process.env.FB_APP_SECRET),
      detail: process.env.FB_PAGE_ACCESS_TOKEN ? "Facebook Page connected" : "FB_PAGE_ACCESS_TOKEN / FB_APP_SECRET not set",
    },
    WEBSITE_CHAT: { configured: true, detail: "Built-in (embed /chat-widget.js on your website)" },
  };
}

// ── Email ──
// EMAIL_DRIVER=brevo (default): Brevo transactional email API (https://api.brevo.com/v3/smtp/email)
// EMAIL_DRIVER=smtp: any SMTP server via nodemailer
export type EmailDriver = "brevo" | "smtp";

export function emailDriver(): EmailDriver {
  return (process.env.EMAIL_DRIVER || "brevo").trim().toLowerCase() === "smtp" ? "smtp" : "brevo";
}

export function emailStatus() {
  const from = process.env.EMAIL_FROM;
  if (emailDriver() === "brevo") {
    const ok = !!(process.env.BREVO_API_KEY && from && parseAddress(from));
    return { configured: ok, detail: ok ? `Brevo API · ${from}` : "BREVO_API_KEY / EMAIL_FROM not set" };
  }
  const ok = !!(process.env.SMTP_HOST && from);
  return { configured: ok, detail: ok ? `SMTP ${process.env.SMTP_HOST}` : "SMTP_HOST / EMAIL_FROM not set" };
}

/** Parses `Name <email@x>` or `email@x`. */
export function parseAddress(value: string): { name?: string; email: string } | null {
  const v = value.trim().replace(/^['"]|['"]$/g, "");
  const m = v.match(/^\s*"?([^"<]*?)"?\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/);
  if (m) return { ...(m[1].trim() ? { name: m[1].trim() } : {}), email: m[2] };
  return /^[^\s<>@]+@[^\s<>@]+$/.test(v) ? { email: v } : null;
}

let mailer: Transporter | null = null;
function getMailer() {
  if (!mailer) {
    mailer = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === "true",
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return mailer;
}

export interface EmailAttachment {
  name: string;
  content: Buffer;
  contentType: string;
}

async function sendViaBrevo(to: string, subject: string, text: string, html?: string, headers?: Record<string, string>, attachments?: EmailAttachment[]) {
  const sender = parseAddress(process.env.EMAIL_FROM ?? "");
  const recipient = parseAddress(to);
  if (!sender) throw new Error("EMAIL_FROM is not a valid address");
  if (!recipient) throw new Error(`Invalid recipient address: ${to}`);
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": process.env.BREVO_API_KEY!, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender,
      to: [recipient],
      subject,
      textContent: text,
      ...(html ? { htmlContent: html } : {}),
      ...(headers && Object.keys(headers).length ? { headers } : {}),
      ...(attachments?.length ? { attachment: attachments.map((a) => ({ name: a.name, content: a.content.toString("base64") })) } : {}),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { messageId?: string; message?: string; code?: string };
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${data.message ?? data.code ?? "send failed"}`);
  return data.messageId ?? "";
}

export async function sendEmail(to: string, subject: string, text: string, html?: string, headers?: Record<string, string>, attachments?: EmailAttachment[]) {
  const status = emailStatus();
  if (!status.configured) throw new Error(`Email is not configured (${status.detail})`);
  if (emailDriver() === "brevo") return sendViaBrevo(to, subject, text, html, headers, attachments);
  const info = await getMailer().sendMail({
    from: process.env.EMAIL_FROM,
    to,
    subject,
    text,
    html,
    headers,
    attachments: attachments?.map((a) => ({ filename: a.name, content: a.content, contentType: a.contentType })),
  });
  return info.messageId as string;
}

// ── SMS ──
export async function sendSms(to: string, body: string) {
  const provider = process.env.SMS_PROVIDER;
  if (!transportStatus().SMS.configured) throw new Error("SMS is not configured");
  if (provider === "twilio") {
    const sid = process.env.TWILIO_ACCOUNT_SID!;
    const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { authorization: `Basic ${auth}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: to, From: process.env.TWILIO_FROM_NUMBER!, Body: body }),
    });
    const data = (await res.json()) as { sid?: string; message?: string };
    if (!res.ok) throw new Error(`Twilio ${res.status}: ${data.message ?? "send failed"}`);
    return data.sid ?? "";
  }
  // Semaphore (Philippines)
  const params = new URLSearchParams({ apikey: process.env.SEMAPHORE_API_KEY!, number: to, message: body });
  if (process.env.SEMAPHORE_SENDER_NAME) params.set("sendername", process.env.SEMAPHORE_SENDER_NAME);
  const res = await fetch("https://api.semaphore.co/api/v4/messages", { method: "POST", body: params });
  const data = (await res.json()) as { message_id?: number }[] | { message?: string };
  if (!res.ok || !Array.isArray(data)) throw new Error(`Semaphore ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
  return String(data[0]?.message_id ?? "");
}

/** Validates Twilio's X-Twilio-Signature header for an inbound webhook. */
export function verifyTwilioSignature(url: string, params: Record<string, string>, signature: string | null) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token || !signature) return false;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const expected = createHmac("sha1", token).update(data).digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ── Facebook (Messenger Send API + Page posts) ──
const graph = () => `https://graph.facebook.com/${process.env.FB_GRAPH_VERSION || "v21.0"}`;

export async function sendMessenger(psid: string, text: string) {
  if (!transportStatus().MESSENGER.configured) throw new Error("Facebook Messenger is not configured");
  const res = await fetch(`${graph()}/me/messages?access_token=${encodeURIComponent(process.env.FB_PAGE_ACCESS_TOKEN!)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ recipient: { id: psid }, messaging_type: "RESPONSE", message: { text } }),
  });
  const data = (await res.json()) as { message_id?: string; error?: { message: string } };
  if (!res.ok) throw new Error(`Messenger ${res.status}: ${data.error?.message ?? "send failed"}`);
  return data.message_id ?? "";
}

export async function fetchMessengerProfile(psid: string) {
  if (!process.env.FB_PAGE_ACCESS_TOKEN) return null;
  try {
    const res = await fetch(
      `${graph()}/${psid}?fields=first_name,last_name&access_token=${encodeURIComponent(process.env.FB_PAGE_ACCESS_TOKEN)}`,
    );
    if (!res.ok) return null;
    const d = (await res.json()) as { first_name?: string; last_name?: string };
    return [d.first_name, d.last_name].filter(Boolean).join(" ") || null;
  } catch {
    return null;
  }
}

export function verifyFacebookSignature(rawBody: string, header: string | null) {
  const secret = process.env.FB_APP_SECRET;
  if (!secret || !header?.startsWith("sha256=")) return false;
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function publishFacebookPost(message: string, link?: string) {
  const pageId = process.env.FB_PAGE_ID;
  const token = process.env.FB_PAGE_ACCESS_TOKEN;
  if (!pageId || !token) throw new Error("Facebook Page posting is not configured (FB_PAGE_ID / FB_PAGE_ACCESS_TOKEN)");
  const body = new URLSearchParams({ message, access_token: token });
  if (link) body.set("link", link);
  const res = await fetch(`${graph()}/${pageId}/feed`, { method: "POST", body });
  const data = (await res.json()) as { id?: string; error?: { message: string } };
  if (!res.ok) throw new Error(`Facebook ${res.status}: ${data.error?.message ?? "post failed"}`);
  return data.id ?? "";
}
