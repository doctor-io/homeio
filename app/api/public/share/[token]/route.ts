import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { type NextRequest, NextResponse } from "next/server";
import {
  findOpenShareLink,
  isShareLinkUnlocked,
  resolveSharedFile,
  shareUnlockCookieName,
  sharedFileKind,
} from "@/lib/server/modules/files/share-links";

export const runtime = "nodejs";

// The shared file itself, for anyone holding the link. No session: the token
// is the permission. ?download=1 hands it over as a file, when the owner allows.

const HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Referrer-Policy": "no-referrer",
};

function byteRange(header: string | null, size: number) {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (match[1] === "" && match[2] === "")) return null;
  const start = match[1] === "" ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === "" || match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start <= end && start < size ? { start, end } : "unsatisfiable";
}

export async function GET(request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const link = await findOpenShareLink(token);
  if (!link) return NextResponse.json({ error: "This link has stopped working" }, { status: 404, headers: HEADERS });
  if (!isShareLinkUnlocked(link, request.cookies.get(shareUnlockCookieName(token))?.value)) {
    return NextResponse.json({ error: "Password required" }, { status: 401, headers: HEADERS });
  }

  let file;
  try {
    file = await resolveSharedFile(link);
  } catch {
    return NextResponse.json({ error: "The file is no longer there" }, { status: 404, headers: HEADERS });
  }

  const name = path.basename(file.path);
  const kind = sharedFileKind(name);
  const download = request.nextUrl.searchParams.get("download") === "1" || !kind.inline;
  if (download && !link.allowDownload) {
    return NextResponse.json({ error: "Downloads are off for this link" }, { status: 403, headers: HEADERS });
  }

  const { size } = await stat(file.absolutePath);
  const headers: Record<string, string> = {
    ...HEADERS,
    "Content-Type": kind.mime,
    "Accept-Ranges": "bytes",
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}`,
  };

  const range = kind.inline === "video" || kind.inline === "audio" ? byteRange(request.headers.get("range"), size) : null;
  if (range === "unsatisfiable") {
    return new NextResponse(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  }
  if (range) {
    const stream = createReadStream(file.absolutePath, range);
    return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        ...headers,
        "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
        "Content-Length": String(range.end - range.start + 1),
      },
    });
  }

  const stream = createReadStream(file.absolutePath);
  return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
    status: 200,
    headers: { ...headers, "Content-Length": String(size) },
  });
}
