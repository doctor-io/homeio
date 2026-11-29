import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { deleteCustomWallpaper, readCustomWallpaper } from "@/lib/server/modules/system/wallpaper-service";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ name: string }> },
) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  const { name } = await params;
  const image = await readCustomWallpaper(name, new URL(request.url).searchParams.has("thumb"));
  if (!image) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return new NextResponse(new Uint8Array(image), {
    headers: {
      "Content-Type": "image/webp",
      // Names are random per upload, so the file behind a name never changes.
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ name: string }> },
) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  const { name } = await params;
  if (!(await deleteCustomWallpaper(name))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return new NextResponse(null, { status: 204 });
}
