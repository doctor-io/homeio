import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getPhotoImportStatus, startPhotoImport } from "@/lib/server/modules/files/photo-import";

export const runtime = "nodejs";

function drivePathOf(request: Request) {
  const value = new URL(request.url).searchParams.get("path")?.trim() ?? "";
  return value.startsWith("Removable/") ? value : null;
}

async function respond(request: Request, run: (drivePath: string) => Promise<unknown>) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const drivePath = drivePathOf(request);
  if (!drivePath) return NextResponse.json({ error: "path must be a USB drive" }, { status: 400 });
  try {
    return NextResponse.json({ data: await run(drivePath) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Couldn’t read the drive" }, { status: 400 });
  }
}

/** GET /api/v1/files/usb/photos?path=Removable/<drive> — new photos, or the running import. */
export function GET(request: Request) {
  return respond(request, getPhotoImportStatus);
}

/** POST — copy them into Pictures/<year>, in the background. */
export function POST(request: Request) {
  return respond(request, startPhotoImport);
}
