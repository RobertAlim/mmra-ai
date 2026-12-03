/** Permission-checked redirect to a short-lived R2 URL (the bucket stays private). ?download=1 forces a download. */
import { NextResponse, type NextRequest } from "next/server";
import { api } from "@/lib/inspections/api";
import { attachmentDownloadUrl } from "@/lib/inspections/service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return api(req, async (user) => {
    const url = await attachmentDownloadUrl(user, id, req.nextUrl.searchParams.get("download") === "1");
    return NextResponse.redirect(url, { status: 302, headers: { "cache-control": "private, max-age=60" } });
  });
}
