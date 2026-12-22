import { NextResponse } from "next/server";
import { byteRange, fileStream } from "@/lib/server/http/file-stream";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { lightVideo } from "@/lib/server/modules/photos/light-videos";

export const runtime = "nodejs";

const ID = /^[0-9a-f-]{36}$/;

/** GET — the 720p copy of a video, in ranges so the player can seek. 404 while there is none: the original is played. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await params;
  const video = ID.test(id) ? await lightVideo(id) : null;
  if (!video) return NextResponse.json({ error: "No light copy of this one", code: "not_found" }, { status: 404 });

  const { file, size } = video;
  const headers = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  const range = byteRange(request.headers.get("range"), size);
  if (range === "unsatisfiable") return new NextResponse(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  if (!range) return new NextResponse(fileStream(file), { headers: { ...headers, "Content-Length": String(size) } });
  return new NextResponse(fileStream(file, range), {
    status: 206,
    headers: { ...headers, "Content-Range": `bytes ${range.start}-${range.end}/${size}`, "Content-Length": String(range.end - range.start + 1) },
  });
}
