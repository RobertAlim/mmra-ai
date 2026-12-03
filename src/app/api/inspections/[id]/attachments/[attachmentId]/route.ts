/** POST = confirm the upload finished · PATCH { caption?, areaId?, remove? } */
import type { NextRequest } from "next/server";
import { api, jsonBody } from "@/lib/inspections/api";
import { confirmUpload, getInspectionFor, updateAttachment } from "@/lib/inspections/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; attachmentId: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id, attachmentId } = await params;
  return api(req, async (user) => {
    const a = await confirmUpload(user, id, attachmentId);
    return { id: a.id, status: a.status };
  });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id, attachmentId } = await params;
  return api(req, async (user) => {
    await getInspectionFor(user, id);
    const b = await jsonBody(req);
    await updateAttachment(user, attachmentId, {
      caption: typeof b.caption === "string" ? b.caption : undefined,
      areaId: b.areaId === null || typeof b.areaId === "string" ? (b.areaId as string | null) : undefined,
      remove: b.remove === true,
    });
    return { ok: true };
  });
}
