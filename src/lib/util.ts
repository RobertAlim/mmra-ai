import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function money(n: number | null | undefined, currency = "PHP") {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return new Intl.NumberFormat("en-PH", { style: "currency", currency, maximumFractionDigits: 2 }).format(n);
}

export function fmtDate(d: Date | null | undefined, withTime = true) {
  if (!d) return "—";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: process.env.APP_TIMEZONE || "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "2-digit",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(d);
}

export const pct = (n: number) => `${(Number.isFinite(n) ? n : 0).toFixed(1)}%`;

export function sha256(s: string) {
  return createHash("sha256").update(s).digest("hex");
}

export function normalizeText(s: string) {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

export function normalizeEmail(s: string) {
  return s.trim().toLowerCase();
}

/** Normalizes PH-style numbers to E.164 (+63…). Leaves other international numbers intact. */
export function normalizePhone(s: string) {
  const digits = s.replace(/[^\d+]/g, "");
  if (!digits) return "";
  if (digits.startsWith("+")) return digits;
  if (digits.startsWith("63")) return `+${digits}`;
  if (digits.startsWith("09") && digits.length === 11) return `+63${digits.slice(1)}`;
  if (digits.startsWith("9") && digits.length === 10) return `+63${digits}`;
  return digits;
}

export function sign(value: string) {
  const secret = process.env.SESSION_SECRET || "insecure-dev-secret";
  return createHmac("sha256", secret).update(value).digest("base64url");
}

export function verifySignature(value: string, signature: string) {
  const expected = Buffer.from(sign(value));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function addDays(d: Date, days: number) {
  return new Date(d.getTime() + days * 86_400_000);
}

export function truncate(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
