/** Client download of a sent proposal (private token link). Serves the owner-approved, archived version only. */
import { NextResponse, type NextRequest } from "next/server";
import { approvedPdf, proposalByToken } from "@/lib/proposals/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const p = await proposalByToken(token);
  if (!p) return new NextResponse("Not found", { status: 404 });
  const { pdf, verified } = await approvedPdf(p);
  if (!verified) return new NextResponse("Document unavailable – please contact us.", { status: 409 });
  return new NextResponse(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${p.number}.pdf"`, "cache-control": "private, no-store", "x-robots-tag": "noindex" } });
}
