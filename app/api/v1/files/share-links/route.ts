import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { FileServiceError } from "@/lib/server/modules/files/service";
import {
  deleteShareLinkForPath,
  findShareLinkForPath,
  saveShareLink,
} from "@/lib/server/modules/files/share-links";

export const runtime = "nodejs";

const saveSchema = z.object({
  path: z.string().min(1),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  password: z.string().min(1).max(200).nullable().optional(),
  allowDownload: z.boolean(),
});

function failure(error: unknown) {
  if (error instanceof FileServiceError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
  }
  throw error;
}

/** The file's link, or null when it has none. */
export async function GET(request: NextRequest) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const path = request.nextUrl.searchParams.get("path");
  if (!path) return NextResponse.json({ error: "Missing path" }, { status: 400 });
  return NextResponse.json({ link: await findShareLinkForPath(path) });
}

export async function POST(request: NextRequest) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const parsed = saveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid share link" }, { status: 400 });
  try {
    return NextResponse.json({ link: await saveShareLink(parsed.data) });
  } catch (error) {
    return failure(error);
  }
}

/** Stop sharing: the link stops working at once. */
export async function DELETE(request: NextRequest) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const path = request.nextUrl.searchParams.get("path");
  if (!path) return NextResponse.json({ error: "Missing path" }, { status: 400 });
  await deleteShareLinkForPath(path);
  return NextResponse.json({ ok: true });
}
