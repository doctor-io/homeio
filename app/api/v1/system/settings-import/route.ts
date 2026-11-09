import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { applyImport, SettingsExportError } from "@/lib/server/modules/system/settings-export";

export const runtime = "nodejs";

const MAX_BYTES = 20 * 1024 * 1024;

/** POST multipart { file, password } — adds what is missing, says what it added. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const password = String(form?.get("password") ?? "");
  if (!(file instanceof Blob) || file.size === 0) return NextResponse.json({ error: "Choose the .homeio file", code: "validation_error" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "That file is too big to be a settings file", code: "validation_error" }, { status: 400 });
  try {
    const data = await applyImport(Buffer.from(await file.arrayBuffer()), password);
    return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SettingsExportError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    throw error;
  }
}
