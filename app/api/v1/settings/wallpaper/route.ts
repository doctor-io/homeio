import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import {
  listCustomWallpapers,
  saveCustomWallpaper,
  WALLPAPER_MAX_UPLOAD_BYTES,
} from "@/lib/server/modules/system/wallpaper-service";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  return NextResponse.json({ data: { wallpapers: await listCustomWallpapers() } });
}

export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No image uploaded" }, { status: 400 });
  }
  if (file.size > WALLPAPER_MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "Image is larger than 10 MB" }, { status: 413 });
  }

  try {
    const src = await saveCustomWallpaper(Buffer.from(await file.arrayBuffer()));
    return NextResponse.json({ data: { src } });
  } catch {
    return NextResponse.json({ error: "That file is not a readable image" }, { status: 400 });
  }
}
