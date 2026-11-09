import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { EmailError, readSmtp, writeSmtp } from "@/lib/server/modules/notifications/email";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await readSmtp() }, { headers: NO_STORE });
}

/** PUT { host, port, security, username, from, alerts, password? } */
export async function PUT(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    return NextResponse.json({ data: await writeSmtp(await request.json().catch(() => ({}))) }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof EmailError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    throw error;
  }
}
