import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { OffsiteError, readOffsite, writeOffsite } from "@/lib/server/modules/system/offsite-backup";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await readOffsite() }, { headers: NO_STORE });
}

/** PUT { enabled, shareId, folder, encrypt, password? } */
export async function PUT(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    return NextResponse.json({ data: await writeOffsite(await request.json().catch(() => ({}))) }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof OffsiteError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    throw error;
  }
}
