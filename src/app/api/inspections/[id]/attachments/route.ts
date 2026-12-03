/** GET attachments · POST { kind, fileName, contentType, size, caption?, areaId?, clientRef? } → presigned upload URL. */
import type { NextRequest } from "next/server";
import { api, jsonBody } from "@/lib/inspections/api";
import { getInspectionFor, listAttachments, requestUpload } from "@/lib/inspections/service";
import type { FileKind } from "@/lib/storage/r2";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return api(req, async (user) => {
    await getInspectionFor(user, id);
    return { attachments: await listAttachments(id) };
  });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return api(req, async (user) => {
    const b = await jsonBody(req);
    return requestUpload(user, id, {
      kind: String(b.kind) as FileKind,
      fileName: String(b.fileName ?? "file"),
      contentType: String(b.contentType ?? ""),
      size: Number(b.size),
      caption: typeof b.caption === "string" ? b.caption : "",
      areaId: typeof b.areaId === "string" ? b.areaId : null,
      clientRef: typeof b.clientRef === "string" ? b.clientRef : null,
    });
  });
}
