/** GET the inspection document · PUT { document, baseVersion, force? } to save (409 on version conflict). */
import { NextResponse, type NextRequest } from "next/server";
import { api, jsonBody } from "@/lib/inspections/api";
import { getInspectionFor, listAttachments, loadDocument, saveDocument } from "@/lib/inspections/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return api(req, async (user) => {
    const { insp, access } = await getInspectionFor(user, id);
    return { version: insp.version, status: insp.status, canEdit: access.canEdit, document: await loadDocument(id), attachments: await listAttachments(id) };
  });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return api(req, async (user) => {
    const body = await jsonBody(req);
    const result = await saveDocument(user, id, { document: body.document, baseVersion: Number(body.baseVersion), force: body.force === true });
    return result.ok ? result : NextResponse.json(result, { status: 409 });
  });
}
