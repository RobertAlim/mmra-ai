/** Small helpers for the inspection JSON API (route handlers). */
import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { errorMessage } from "@/lib/util";
import { InspectionError } from "./service";

/** Mutating requests must come from this site (the session cookie is SameSite=Lax; this is defense in depth). */
function sameOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") !== "cross-site";
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function api<T>(req: NextRequest, fn: (user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>) => Promise<T>) {
  if (req.method !== "GET" && !sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Your session has expired. Sign in again – unsynced work stays on this device." }, { status: 401 });
  try {
    const out = await fn(user);
    return out instanceof Response ? out : NextResponse.json(out, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const status = e instanceof InspectionError ? e.status : 400;
    return NextResponse.json({ error: errorMessage(e) }, { status });
  }
}

export async function jsonBody(req: NextRequest) {
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) throw new InspectionError("Expected JSON", 415);
  const text = await req.text();
  if (text.length > 5_000_000) throw new InspectionError("Request too large", 413);
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new InspectionError("Invalid JSON");
  }
}
