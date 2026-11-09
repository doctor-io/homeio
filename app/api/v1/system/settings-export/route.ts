import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { buildExport, SettingsExportError, type ExportPart } from "@/lib/server/modules/system/settings-export";

export const runtime = "nodejs";

/** POST { parts, password } — answers with the encrypted file itself. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const body = (await request.json().catch(() => ({}))) as { parts?: unknown; password?: unknown };
  try {
    const { name, file } = await buildExport(Array.isArray(body.parts) ? (body.parts as ExportPart[]) : [], String(body.password ?? ""));
    return new NextResponse(new Uint8Array(file), {
      headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof SettingsExportError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    throw error;
  }
}
