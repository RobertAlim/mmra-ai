/** Internal PDF: the archived (approved) version, or a draft preview. Requires proposals.view. */
import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { approvedPdf, archiveDownloadUrl, draftPdf, getProposal } from "@/lib/proposals/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "proposals.view")) return new NextResponse("Forbidden", { status: 403 });
  const { id } = await params;
  const d = await getProposal(id);
  if (!d) return new NextResponse("Not found", { status: 404 });
  const { p } = d;
  if (p.archiveSnapshot) {
    const archived = await archiveDownloadUrl(p);
    if (archived) return NextResponse.redirect(archived, 302);
    const { pdf, verified } = await approvedPdf(p);
    return new NextResponse(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${p.number}.pdf"`, "x-archive-verified": String(verified), "cache-control": "private, no-store" } });
  }
  const pdf = await draftPdf(p);
  return new NextResponse(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${p.number}-DRAFT.pdf"`, "cache-control": "private, no-store" } });
}
